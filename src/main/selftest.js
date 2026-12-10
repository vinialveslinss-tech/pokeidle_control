'use strict';
// Autotestes que abrem o app de verdade (use uma pasta de dados separada):
//   DECK_SELFTEST=smoke DECK_DATA_DIR=<pasta> electron .   → injeção, relatório, layout; sai sozinho
//   DECK_SELFTEST=perf  DECK_DATA_DIR=<pasta> electron .   → 4 contas: consumo em grade, ampliada e minimizado
// O resultado fica em <pasta>/selftest-<fase>.json e no console.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { Store } = require('./store');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(deck, id) {
  const wc = deck.view(id)?.webContents;
  if (!wc) return { error: 'sem página' };
  try {
    return await wc.executeJavaScript(`({
      url: location.href,
      bridge: typeof window.__deck,
      recompra: typeof window.__deckRecompra,
      fps: window.__deckFps ? window.__deckFps.get() : null,
      motion: window.__deckMotion ? window.__deckMotion.get() : null,
      echo: !!window.__deckEcho,
      report: !!window.__deckReport,
      ua: navigator.userAgent,
      visibility: document.visibilityState,
    })`);
  } catch (err) {
    return { error: err.message };
  }
}

/** Média de N leituras do medidor (uma a cada 3 s). */
async function average(deck, secs) {
  const samples = [];
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    await sleep(3100);
    if (deck.modules.metrics.last) samples.push(deck.modules.metrics.last);
  }
  const avg = (f) => Math.round((samples.reduce((s, m) => s + f(m), 0) / Math.max(1, samples.length)) * 10) / 10;
  const cores = samples[0]?.totals.cores || 1;
  return {
    samples: samples.length,
    ramTotalMb: avg((m) => m.totals.game + m.totals.app),
    ramGameMb: avg((m) => m.totals.game),
    ramAppMb: avg((m) => m.totals.app),
    ramGpuMb: avg((m) => m.totals.gpu),
    cpuPctOfMachine: Math.round((avg((m) => m.totals.cpu) / cores) * 100) / 100,
    processes: avg((m) => m.totals.processes),
    perAccount: Object.fromEntries(deck.config.accounts.map((a) => [a.name, {
      mem: avg((m) => m.accounts[a.id]?.mem || 0),
      cpuPctOfMachine: Math.round((avg((m) => m.accounts[a.id]?.cpu || 0) / cores) * 100) / 100,
      state: deck.rt(a.id).state,
    }])),
  };
}

async function run(deck, phase) {
  const out = { phase, started: new Date().toISOString() };
  const finish = () => {
    const file = path.join(deck.dataDir, `selftest-${phase}.json`);
    fs.writeFileSync(file, JSON.stringify(out, null, 2));
    console.log('SELFTEST_RESULT ' + JSON.stringify(out, null, 1));
    app.exit(0);
  };
  try {
    if (phase === 'shot') {
      // Foto da interface e de cada conta, para conferir o visual sem olhar a tela.
      while (deck.config.accounts.length < 2) deck.add();
      await sleep(15000);
      out.files = [];
      const save = async (wc, name) => {
        const file = path.join(deck.dataDir, `shot-${name}.png`);
        fs.writeFileSync(file, (await wc.capturePage()).toPNG());
        out.files.push(file);
      };
      await save(deck.win.webContents, 'deck');
      const ia = deck.modules.ipc.openIa();
      await sleep(2500);
      // A janela IA rola: uma foto por "tela" de altura.
      const height = await ia.webContents.executeJavaScript('document.documentElement.scrollHeight');
      const view = await ia.webContents.executeJavaScript('innerHeight');
      for (let y = 0, n = 1; y < height && n <= 5; y += view - 40, n++) {
        await ia.webContents.executeJavaScript(`scrollTo(0, ${y})`);
        await sleep(300);
        await save(ia.webContents, n === 1 ? 'ia' : `ia-${n}`);
      }
      for (const { id, wc } of deck.gameViews()) await save(wc, deck.store.account(id)?.name.replace(/\W+/g, '') || id);
      return finish();
    }
    if (phase === 'google') {
      // Login com Google: o clique na conta abre o navegador comum (fora da tela no teste) e a sessão volta para a conta.
      const id = deck.config.accounts[0].id;
      const wc = deck.views.get(id).webContents;
      const lock = path.join(deck.google.profileOf(id), 'lockfile');
      deck.google.o.args = ['--window-position=-2400,0'];
      const avisos = [];
      deck.tellLogin = (_id, text) => avisos.push(text);
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        if (await wc.executeJavaScript(`!!document.querySelector('#btn-google:not(.hidden)')`).catch(() => false)) break;
      }
      await wc.executeJavaScript(`document.querySelector('#btn-google').click()`);
      await sleep(9000);
      out.contaNoJogo = wc.getURL();
      out.loginAtivo = !!deck.google.flow;
      out.navegadorAberto = fs.existsSync(lock);
      out.avisos = avisos.length;
      await deck.google.stop();
      out.navegadorFechado = !fs.existsSync(lock);
      out.entregou = await deck.applyLoginSession(id, { sessao: JSON.stringify({ nick: 'teste', token: 'teste' }), 'id-dispositivo': 'dev-selftest-1' });
      await sleep(4000);
      out.dispositivoNaConta = await wc.executeJavaScript(`localStorage.getItem('id-dispositivo')`);
      return finish();
    }
    if (phase === 'ui') {
      const id = deck.config.accounts[0].id;
      const errors = [];
      const watch = (win, name) => win.webContents.on('console-message', (e) => {
        if (e.level === 'error') errors.push(`${name}: ${e.message}`);
      });
      watch(deck.win, 'deck');
      deck.modules.automation.openRestock(id);
      watch(deck.modules.automation.restockWindows.get(id), 'recompra');
      watch(deck.modules.ipc.openIa(), 'ia');
      // Piloto ligado na conta 1 (sem login, ele só relata) e, com DECK_TEST_LLM, uma volta do gerente contra
      // um provedor de mentira compatível com OpenAI.
      const ctl = deck.modules.control;
      ctl.pilot.set({ on: { [id]: true } });
      if (process.env.DECK_TEST_LLM) {
        ctl.manager.set({ provider: 'openai', preset: 'custom', baseUrl: process.env.DECK_TEST_LLM, model: 'teste', key: 'chave-teste' });
        out.managerKeySealed = deck.config.manager.key.startsWith('enc:');
        out.managerKeyBack = ctl.manager.key() === 'chave-teste';
        await ctl.manager.runNow('teste');
        out.manager = ctl.manager.info().ultima;
      }
      await sleep(8000);
      out.pilot = ctl.pilot.info().accounts[0];
      out.log = ctl.log.slice(-6).map((e) => e.line);
      ctl.pilot.set({ on: { [id]: false } });
      const texts = {};
      for (const [key, win] of deck.modules.windows.open_) {
        texts[key] = (await win.webContents.executeJavaScript('document.body.innerText').catch((e) => String(e))).slice(0, 300);
      }
      texts.deck = (await deck.win.webContents.executeJavaScript('document.body.innerText')).slice(0, 400);
      out.errors = errors;
      out.texts = texts;
      return finish();
    }
    if (phase === 'perf') {
      while (deck.config.accounts.length < 4) deck.add();
      deck.setLayout('grid');
    }
    await sleep(phase === 'perf' ? 30000 : 25000);
    out.accounts = {};
    for (const a of deck.config.accounts) {
      out.accounts[a.name] = { status: deck.rt(a.id).status, gotReport: !!deck.rt(a.id).report, report: deck.rt(a.id).report && { login: deck.rt(a.id).report.login, ultra: deck.rt(a.id).report.ultra, connected: deck.rt(a.id).report.connected }, probe: await probe(deck, a.id) };
    }
    out.view = deck.computeView()?.panes.map((p) => ({ name: p.name, state: p.state, rect: p.rect }));
    if (phase === 'perf') {
      out.grid = await average(deck, 45);
      deck.setLayout('focus');
      await sleep(3000);
      out.focus = await average(deck, 45);
      deck.win.minimize();
      await sleep(3000);
      out.minimized = await average(deck, 45);
      deck.win.restore();
      deck.setLayout('grid');
    } else {
      out.metrics = await average(deck, 10);
      const owner = new Map();
      for (const { id, wc } of deck.gameViews()) {
        const main = wc.getOSProcessId();
        for (const f of wc.mainFrame.framesInSubtree) owner.set(f.osProcessId, (deck.store.account(id)?.name || id) + (f.osProcessId === main ? '' : ' (iframe ' + (() => { try { return new URL(f.url).host; } catch { return f.url; } })() + ')'));
      }
      out.processes = app.getAppMetrics().map((m) => ({ type: m.type, name: m.name || m.serviceName || '', mb: Math.round(m.memory.workingSetSize / 1024), owner: owner.get(m.pid) || '' }));
    }
  } catch (err) {
    out.error = String(err?.stack || err);
  }
  finish();
}

module.exports = { run, Store };
