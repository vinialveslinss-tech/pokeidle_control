'use strict';
// Acesso de IA: qualquer IA (por MCP ou pela API HTTP local) lê e mexe nas contas, dentro da permissão de cada
// conta, com tudo anotado no registro de ações. O servidor só escuta em 127.0.0.1 e pede o token do app.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TOOLS } = require('./tools');
const { McpServer } = require('./mcp');
const { Pilot } = require('./pilot');
const { Manager } = require('./manager');
const { evalIn } = require('../automation');

const LEVELS = ['nenhum', 'ler', 'atalhos', 'total'];
const LOG_KEEP = 300;
const LOG_FILE_MAX = 1_000_000;

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const brief = (v, n = 140) => {
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  s = String(s ?? '').replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

class Control {
  constructor(deck) {
    this.deck = deck;
    this.log = [];
    this.queues = new Map(); // id → promessa: uma ação por vez em cada conta
    this.server = new McpServer(this);
    this.pilot = new Pilot(this);
    this.manager = new Manager(this);
    this.status = { listening: false, port: null, error: null };
    this.logFile = path.join(deck.dataDir, 'acoes.log');
    this.bridgeFile = path.join(deck.dataDir, 'controle.json');
  }

  get cfg() {
    return this.deck.config.control;
  }

  get tools() {
    return TOOLS;
  }

  start() {
    this.trimLogFile();
    this.pilot.start();
    this.manager.start();
    if (this.cfg.enabled) this.listen();
    else this.writeBridge();
  }

  async listen() {
    try {
      this.status.port = await this.server.listen(this.cfg.port);
      this.status.listening = true;
      this.status.error = null;
    } catch (err) {
      this.status.listening = false;
      this.status.error = err.code === 'EADDRINUSE' ? `a porta ${this.cfg.port} já está em uso por outro programa` : err.message;
      console.error('[ia] o acesso de IA não abriu:', this.status.error);
    }
    this.writeBridge();
    this.changed();
  }

  async stopListening() {
    await this.server.close();
    this.status.listening = false;
    this.writeBridge();
    this.changed();
  }

  /** O arquivo que a ponte MCP (mcp/pokeidle-mcp.js) lê para achar o app, sem você copiar o token. */
  writeBridge() {
    const info = this.status.listening ? { url: this.url(), porta: this.status.port, token: this.cfg.token } : { desligado: true };
    try {
      fs.writeFileSync(this.bridgeFile, JSON.stringify(info, null, 2));
    } catch (err) {
      console.error('[ia] não gravou', this.bridgeFile, err.message);
    }
  }

  url() {
    return `http://127.0.0.1:${this.status.port || this.cfg.port}/mcp`;
  }

  // ---------- contas e permissões ----------

  access(id) {
    const a = this.cfg.access[id];
    return LEVELS.includes(a) ? a : 'total';
  }

  /** "2", 2, "Conta 2", "conta 2" ou o id. */
  resolve(ref) {
    const accounts = this.deck.config.accounts;
    if (ref === undefined || ref === null || ref === '') throw new Error('diga a conta (número, nome ou id); veja listar_contas');
    const s = String(ref).trim();
    if (/^\d+$/.test(s) && accounts[Number(s) - 1]) return accounts[Number(s) - 1];
    const hit = accounts.find((a) => a.id === s) || accounts.find((a) => a.name.toLowerCase() === s.toLowerCase());
    if (!hit) throw new Error(`não há conta "${s}"; contas: ${accounts.map((a, i) => `${i + 1}=${a.name}`).join(', ')}`);
    return hit;
  }

  allowed(level) {
    return this.deck.config.accounts.filter((a) => !a.off && LEVELS.indexOf(this.access(a.id)) >= LEVELS.indexOf(level));
  }

  check(account, level) {
    if (!level) return;
    const have = this.access(account.id);
    if (LEVELS.indexOf(have) < LEVELS.indexOf(level)) {
      throw new Error(`a IA não tem permissão "${level}" na ${account.name} (tem "${have}"); o jogador muda isso na janela IA do app`);
    }
    if (this.cfg.paused && level !== 'ler') throw new Error('a IA está pausada pelo jogador (só leitura até ele retomar)');
  }

  gameWc(id) {
    const account = this.deck.store.account(id);
    const wc = this.deck.view(id)?.webContents;
    if (!account || account.off || !wc || wc.isDestroyed()) throw new Error(`a ${account?.name || 'conta'} está desligada`);
    if (!this.deck.onGame(wc)) throw new Error(`a ${account.name} ainda está carregando o jogo; tente de novo em alguns segundos`);
    return wc;
  }

  /** Chama uma função do controle dentro da página (src/inject/control.js). */
  async page(id, method, args = [], ms = 15_000) {
    const wc = this.gameWc(id);
    const code = `(async () => { const c = window.__deckControl; if (!c) return { __erro: 'o controle não está nesta página; recarregue a conta' };
      try { return { r: await c.${method}(${args.map((a) => JSON.stringify(a ?? null)).join(',')}) }; } catch (e) { return { __erro: String(e && e.message || e) }; } })()`;
    const out = await evalIn(wc, code, ms);
    if (out?.__erro) throw new Error(out.__erro);
    return out?.r;
  }

  async screenshot(id, width) {
    const wc = this.gameWc(id);
    let img = await wc.capturePage();
    if (img.isEmpty()) throw new Error('a conta não tem imagem agora (escondida e sem desenhar); use ler_tela, ou mostre a conta no deck');
    const max = Math.min(1600, Math.max(320, Number(width) || 900));
    if (img.getSize().width > max) img = img.resize({ width: max, quality: 'good' });
    return { image: { data: img.toJPEG(75).toString('base64'), mimeType: 'image/jpeg' }, data: `foto da ${this.deck.store.account(id).name} (${img.getSize().width}×${img.getSize().height})` };
  }

  accountsInfo() {
    const panes = new Map((this.deck.lastView?.panes || []).map((p) => [p.id, p]));
    return this.deck.config.accounts.map((a, i) => {
      const rep = this.deck.rt(a.id).report;
      const pane = panes.get(a.id);
      return {
        numero: i + 1,
        nome: a.name,
        id: a.id,
        situacao: a.off ? 'desligada' : pane?.state === 'hidden' ? 'escondida (rodando, sem desenhar)' : 'visível',
        login: rep ? (rep.login ? 'na tela de login' : rep.connected ? 'conectada' : 'sem conexão com o jogo') : 'carregando',
        nick: rep?.nick || null,
        ouro: rep?.connected ? rep.gold : null,
        ultra: rep?.ultra === 'on',
        permissaoDaIA: this.access(a.id),
      };
    });
  }

  // ---------- chamada de ferramenta ----------

  /** Roda uma ferramenta pedida por uma IA. Erros viram mensagem (a IA lê e corrige o pedido). */
  async call(name, args, client = 'IA') {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw Object.assign(new Error(`ferramenta desconhecida: ${name}`), { unknownTool: true });
    args = args && typeof args === 'object' ? args : {};
    let account = null;
    const started = Date.now();
    try {
      if (tool.input.conta && (args.conta !== undefined || !tool.optionalAccount)) {
        account = this.resolve(args.conta);
        this.check(account, tool.level);
      } else if (tool.level && this.cfg.paused && tool.level !== 'ler') {
        throw new Error('a IA está pausada pelo jogador');
      }
      const run = () => tool.run(this, args, account);
      const result = account ? await this.serial(account.id, run) : await run();
      this.record({ client, tool, account, args, ok: true, result, ms: Date.now() - started });
      return result;
    } catch (err) {
      this.record({ client, tool, account, args, ok: false, result: err.message, ms: Date.now() - started });
      throw err;
    }
  }

  serial(id, fn) {
    const prev = this.queues.get(id) || Promise.resolve();
    const next = prev.catch(() => { }).then(fn);
    this.queues.set(id, next);
    next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); }).catch(() => { });
    return next;
  }

  // ---------- registro ----------

  record({ client, tool, account, args, ok, result, ms }) {
    const shown = { ...args };
    delete shown.conta;
    if (shown.codigo) shown.codigo = brief(shown.codigo, 60);
    const what = Object.keys(shown).length ? `${tool.name} ${brief(shown, 90)}` : tool.name;
    const outcome = ok ? (result?.image ? 'foto' : brief(result?.data ?? result, 120)) : `ERRO: ${brief(result, 160)}`;
    const entry = {
      at: Date.now(), client, tool: tool.name, account: account?.name || null, ok, ms,
      line: `${stamp()}  ${client} · ${account?.name || '—'} · ${what} → ${outcome}`,
    };
    this.log.push(entry);
    if (this.log.length > LOG_KEEP) this.log.splice(0, this.log.length - LOG_KEEP);
    fs.appendFile(this.logFile, entry.line + '\n', () => { });
    this.deck.modules.windows?.broadcast('ia.html', 'ia-log', entry);
    // Ações (não leituras) aparecem no cabeçalho da conta, para você ver a IA trabalhando.
    if (account && tool.level && tool.level !== 'ler') this.deck.note(account.id, `${client === 'Piloto' ? '🧭' : '🤖'} ${client}: ${tool.title.toLowerCase()}${ok ? '' : ' (falhou)'}`);
  }

  trimLogFile() {
    try {
      const st = fs.statSync(this.logFile);
      if (st.size > LOG_FILE_MAX) {
        const text = fs.readFileSync(this.logFile, 'utf8');
        fs.writeFileSync(this.logFile, text.slice(text.indexOf('\n', text.length - LOG_FILE_MAX / 2) + 1));
      }
    } catch { }
  }

  // ---------- janela IA ----------

  info() {
    return {
      enabled: this.cfg.enabled,
      paused: this.cfg.paused,
      listening: this.status.listening,
      error: this.status.error,
      url: this.url(),
      port: this.status.port || this.cfg.port,
      token: this.cfg.token,
      bridge: path.join(this.deck.rootDir || path.join(__dirname, '..', '..', '..'), 'mcp', 'pokeidle-mcp.js'),
      dataDir: this.deck.dataDir,
      accounts: this.deck.config.accounts.map((a, i) => ({ id: a.id, name: a.name, numero: i + 1, access: this.access(a.id), off: a.off })),
      tools: TOOLS.map((t) => ({ name: t.name, title: t.title, level: t.level })),
      log: this.log.slice(-80).map((e) => e.line),
    };
  }

  async set(patch) {
    const c = this.cfg;
    if (patch.access && typeof patch.access === 'object') {
      for (const [id, level] of Object.entries(patch.access)) if (LEVELS.includes(level) && this.deck.store.account(id)) c.access[id] = level;
    }
    if (typeof patch.paused === 'boolean') c.paused = patch.paused;
    if (patch.newToken) c.token = crypto.randomBytes(24).toString('base64url');
    const wantPort = Number(patch.port);
    const portChanged = Number.isInteger(wantPort) && wantPort >= 1024 && wantPort <= 65535 && wantPort !== c.port;
    if (portChanged) c.port = wantPort;
    const enabledChanged = typeof patch.enabled === 'boolean' && patch.enabled !== c.enabled;
    if (enabledChanged) c.enabled = patch.enabled;
    this.deck.store.save();
    if ((enabledChanged || portChanged) && this.status.listening) await this.stopListening();
    if (c.enabled && !this.status.listening) await this.listen();
    else {
      this.writeBridge();
      this.changed();
    }
    return this.info();
  }

  changed() {
    this.deck.modules.windows?.broadcast('ia.html', 'ia-changed', null);
    this.deck.scheduleRefresh?.();
  }

  stop() {
    this.pilot.stop();
    this.manager.stop();
    return this.server.close();
  }
}

module.exports = { Control, LEVELS };
