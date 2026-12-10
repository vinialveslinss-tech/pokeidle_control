'use strict';
// Login com Google pelo navegador de verdade.
//
// O Google recusa login dentro do Electron ("Esse navegador ou app pode não ser seguro") e também num
// Chrome aberto com porta de depuração. Então o app abre um Chrome/Edge comum, sem nada ligado a ele,
// com um perfil só para isso, na página do jogo. A pessoa clica em "Login com Google" lá e entra.
// O jogo guarda a sessão no localStorage desse perfil; o app lê esse arquivo (LevelDB) por fora, passa
// a sessão para a conta, fecha esse navegador e apaga a cópia da sessão do perfil.

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const ORIGIN = 'https://pokeidle.io';
const GAME_URL = `${ORIGIN}/app`;
const KEYS = ['sessao', 'id-dispositivo', 'nick']; // o que a conta precisa para entrar logada
const POLL_MS = 1500;
const LIMITE_MS = 15 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Onde procurar o navegador: Chrome primeiro, depois Edge e Brave. */
function browserCandidates(env = process.env, platform = process.platform) {
  if (platform === 'darwin') {
    return ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Brave Browser.app/Contents/MacOS/Brave Browser']
      .map((p) => path.join('/Applications', p));
  }
  if (platform !== 'win32') return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/brave-browser'];
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
  const apps = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
  return apps.flatMap((a) => roots.map((r) => path.win32.join(r, a)));
}

function findBrowser() {
  return browserCandidates().find((p) => {
    try { return fs.statSync(p).isFile(); } catch { return false; }
  }) || null;
}

const browserName = (exe) => (/msedge/i.test(exe) ? 'Edge' : /brave/i.test(exe) ? 'Brave' : /chrom/i.test(exe) ? 'Chrome' : 'navegador');

/** A conta está indo para o login com Google do jogo? */
function isGoogleStart(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'pokeidle.io' && /^\/auth\/google\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

// ---------- leitura do localStorage do Chrome (LevelDB) ----------

function varint(b, p) {
  let r = 0;
  let s = 0;
  let x;
  do {
    if (p >= b.length) throw new Error('varint');
    x = b[p++];
    r |= (x & 127) << s;
    s += 7;
  } while (x & 128 && s < 35);
  return [r >>> 0, p];
}

/** Um arquivo .log do LevelDB → [{ key: Buffer, value: Buffer|null }] na ordem em que foram escritos. */
function parseLevelDbLog(buf) {
  const out = [];
  const batch = (d) => {
    if (d.length < 12) return;
    let p = 12;
    const n = d.readUInt32LE(8);
    try {
      for (let i = 0; i < n && p < d.length; i++) {
        const tag = d[p++];
        let k;
        [k, p] = varint(d, p);
        const key = d.subarray(p, p + k);
        p += k;
        if (tag === 1) {
          let v;
          [v, p] = varint(d, p);
          out.push({ key, value: d.subarray(p, p + v) });
          p += v;
        } else {
          out.push({ key, value: null });
        }
      }
    } catch { } // registro cortado no fim do arquivo: o resto chega na próxima leitura
  };
  let pos = 0;
  let frags = [];
  while (pos + 7 <= buf.length) {
    const left = 32768 - (pos % 32768);
    if (left < 7) {
      pos += left;
      continue;
    }
    const len = buf.readUInt16LE(pos + 4);
    const type = buf[pos + 6];
    if (!type && !len) {
      pos += left;
      continue;
    }
    if (pos + 7 + len > buf.length) break;
    const d = buf.subarray(pos + 7, pos + 7 + len);
    pos += 7 + len;
    if (type === 1) batch(d);
    else if (type === 2) frags = [d];
    else if (type === 3) frags.push(d);
    else if (type === 4) {
      frags.push(d);
      batch(Buffer.concat(frags));
      frags = [];
    }
  }
  return out;
}

/** Texto do localStorage do Chrome: 1º byte 1 = Latin-1, 0 = UTF-16LE. */
const lsString = (b) => (b[0] === 1 ? b.subarray(1).toString('latin1') : b[0] === 0 ? b.subarray(1).toString('utf16le') : null);

/** localStorage de uma origem no perfil do navegador (só o que está nos .log, que é onde ficam as escritas novas). */
function readOriginStorage(profile, origin = ORIGIN) {
  const dir = path.join(profile, 'Default', 'Local Storage', 'leveldb');
  const prefix = Buffer.from(`_${origin}\x00`, 'latin1');
  const map = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort(); } catch { return map; }
  for (const f of files) {
    let buf;
    try { buf = fs.readFileSync(path.join(dir, f)); } catch { continue; }
    for (const e of parseLevelDbLog(buf)) {
      if (!e.key.subarray(0, prefix.length).equals(prefix)) continue;
      const k = lsString(e.key.subarray(prefix.length));
      if (k == null) continue;
      if (e.value) map.set(k, lsString(e.value));
      else map.delete(k);
    }
  }
  return map;
}

/** A sessão do jogo, se o login terminou nesse perfil. */
function sessionIn(profile) {
  const ls = readOriginStorage(profile);
  let s;
  try { s = JSON.parse(ls.get('sessao') || 'null'); } catch { return null; }
  if (!s?.token) return null;
  const out = {};
  for (const k of KEYS) if (typeof ls.get(k) === 'string') out[k] = ls.get(k);
  return out;
}

// ---------- o navegador ----------

const running = (profile) => fs.existsSync(path.join(profile, 'lockfile')) || fs.existsSync(path.join(profile, 'SingletonLock'));

/** Fecha (com calma, como clicar no X) o navegador desse perfil. */
function closeBrowser(profile) {
  if (process.platform !== 'win32') return Promise.resolve();
  const needle = profile.replace(/'/g, "''");
  const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" | `
    + `Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') -and -not $_.CommandLine.Contains('--type=') } | `
    + 'ForEach-Object { taskkill /PID $_.ProcessId | Out-Null }';
  return new Promise((resolve) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15_000 }, () => resolve()));
}

async function waitClosed(profile, ms) {
  for (let t = 0; t < ms && running(profile); t += 250) await sleep(250);
  return !running(profile);
}

class GoogleLogin {
  /**
   * Cada conta do app tem o próprio perfil de navegador (como tem a própria partição no app): assim o Google
   * de uma conta não entra sozinho na outra.
   * @param {{ profileOf(id): string, args?: string[], note(id, text), tell?(id, text), apply(id, data): Promise<boolean>,
   *           findBrowser?(): string|null, spawn?: Function, close?(profile): Promise<void>, settleMs?: number }} o
   */
  constructor(o) {
    this.o = o;
    this.flow = null;
  }

  wants(url) {
    return isGoogleStart(url);
  }

  profileOf(id) {
    if (!/^[\w-]+$/.test(String(id))) throw new Error('conta inválida');
    return this.o.profileOf(id);
  }

  close(profile) {
    return (this.o.close || closeBrowser)(profile);
  }

  /** A conta `id` clicou em "Login com Google". */
  async start(id) {
    const prev = this.flow;
    if (prev) await this.stop(prev, prev.id === id ? null : 'Login com Google cancelado: outra conta começou um login');
    const exe = (this.o.findBrowser || findBrowser)();
    if (!exe) {
      this.o.note(id, 'Login com Google: instale o Chrome ou o Edge (o Google não deixa entrar dentro do app)');
      return false;
    }
    const flow = { id, profile: null, name: browserName(exe), timer: null, started: Date.now(), seenOpen: false, ending: false };
    this.flow = flow;
    try {
      const profile = flow.profile = this.profileOf(id);
      const first = !fs.existsSync(path.join(profile, 'Local State'));
      // Começa limpo: sem navegador antigo aberto e sem sessão antiga guardada no perfil.
      if (running(profile)) {
        await this.close(profile);
        await waitClosed(profile, 6000);
      }
      fs.mkdirSync(profile, { recursive: true });
      fs.rmSync(path.join(profile, 'Default', 'Local Storage'), { recursive: true, force: true });
      (this.o.spawn || spawn)(exe, [
        `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=560,820', ...(this.o.args || []), GAME_URL,
      ], { detached: true, stdio: 'ignore' }).unref();
      flow.first = first;
    } catch (err) {
      this.end(flow, `Login com Google falhou: ${err.message}`);
      return false;
    }
    this.o.note(id, `Login com Google: no ${flow.name} que abriu, clique em "Login com Google"`);
    this.o.tell?.(id, `O Google não deixa entrar dentro do app, então abri o ${flow.name}.\n\n`
      + 'Nele, clique em "Login com Google" e entre na conta do Google desta conta. Quando o jogo abrir lá, o PokeIdle '
      + `Control pega o login sozinho, fecha o ${flow.name} e a conta entra aqui.`
      + (flow.first
        ? '\n\nEsta conta tem um navegador de login só dela: o Google vai pedir e-mail e senha agora; nas próximas vezes ele já lembra.'
        : '\n\nEntrou na conta errada do Google? No menu ⋯ da conta, use "Esquecer o Google desta conta" e tente de novo.'));
    flow.timer = setInterval(() => this.poll(flow), POLL_MS);
    return true;
  }

  async poll(flow) {
    if (this.flow !== flow || flow.ending) return;
    const open = running(flow.profile);
    if (open) flow.seenOpen = true;
    if (sessionIn(flow.profile)) return this.finish(flow);
    if (flow.seenOpen && !open) return this.end(flow, 'Login com Google cancelado (o navegador foi fechado)');
    if (Date.now() - flow.started > LIMITE_MS) {
      this.end(flow, 'Login com Google expirou; tente de novo');
      this.close(flow.profile);
    }
  }

  /** O login terminou no navegador: fecha (o que grava tudo no disco), pega a sessão e passa para a conta. */
  async finish(flow) {
    flow.ending = true;
    clearInterval(flow.timer);
    const profile = flow.profile;
    this.o.note(flow.id, `Login recebido; fechando o ${flow.name}…`);
    await sleep(this.o.settleMs ?? 2000); // deixa o jogo terminar de gravar (troca de token, apelido)
    await this.close(profile);
    await waitClosed(profile, 8000);
    const session = sessionIn(profile);
    try { fs.rmSync(path.join(profile, 'Default', 'Local Storage'), { recursive: true, force: true }); } catch { }
    if (this.flow !== flow) return;
    if (!session) return this.end(flow, 'Login com Google: a sessão sumiu antes de chegar; tente de novo');
    const ok = await this.o.apply(flow.id, session).catch(() => false);
    this.end(flow, ok ? 'Login com Google concluído' : 'Login com Google: a conta foi fechada antes de receber o login');
  }

  end(flow, text) {
    clearInterval(flow.timer);
    if (this.flow === flow) this.flow = null;
    if (text) this.o.note(flow.id, text);
  }

  /** Cancela a tentativa em andamento e fecha o navegador de login. */
  async stop(flow = this.flow, text = null) {
    if (!flow) return;
    flow.ending = true;
    this.end(flow, text);
    if (!flow.profile) return;
    await this.close(flow.profile);
    await waitClosed(flow.profile, 6000);
  }

  /** A conta tem um navegador de login guardado? */
  has(id) {
    try { return fs.existsSync(this.profileOf(id)); } catch { return false; }
  }

  /** Esquece o Google desta conta: apaga o perfil de navegador dela (o próximo login pede a conta do Google de novo). */
  async forget(id) {
    if (this.flow?.id === id) await this.stop(this.flow, null);
    const profile = this.profileOf(id);
    if (running(profile)) {
      await this.close(profile);
      await waitClosed(profile, 6000);
    }
    fs.rmSync(profile, { recursive: true, force: true });
    return !fs.existsSync(profile);
  }
}

module.exports = { GoogleLogin, isGoogleStart, browserCandidates, findBrowser, parseLevelDbLog, readOriginStorage, sessionIn };
