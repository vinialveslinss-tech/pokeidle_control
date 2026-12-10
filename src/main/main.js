'use strict';
// PokeIdle Control — ponto de entrada.

const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const { APP_NAME, dataDirIn } = require('./paths');
app.setName(APP_NAME);
app.setPath('userData', dataDirIn(app.getPath('appData'), process.env.DECK_DATA_DIR));
const dataDir = app.getPath('userData');
fs.mkdirSync(dataDir, { recursive: true });

// ---------- registro em arquivo (o app não tem console) ----------
(() => {
  const file = path.join(dataDir, 'deck.log');
  try { fs.renameSync(file, path.join(dataDir, 'deck.anterior.log')); } catch { }
  const stream = fs.createWriteStream(file, { flags: 'a' });
  const stamp = () => new Date().toISOString().slice(11, 19);
  for (const level of ['log', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      try {
        stream.write(`${stamp()} [${level}] ${args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
      } catch { }
    };
  }
  process.on('uncaughtException', (err) => console.error('[pânico]', err));
  process.on('unhandledRejection', (err) => console.error('[promessa]', err));
})();

// ---------- chaves do Chromium (antes de o app ficar pronto) ----------
// Medido no teste: com estas chaves, a conta escondida para de desenhar (zero quadros) mas os timers do jogo
// (ping de 25 s e vigia de 10 s) seguem exatos, inclusive depois dos 5 min em que o Chromium costuma
// derrubar para 1 por minuto.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-features', [
  'IntensiveWakeUpThrottling', // timers de página oculta a 1/min depois de 5 min
  'HardwareMediaKeyHandling', // teclas de mídia do teclado não mexem nos jogos
  'MediaSessionService',
  'SpareRendererForSitePerProcess', // não deixa um renderizador reserva ocioso
].join(','));
app.commandLine.appendSwitch('process-per-site'); // janelas do mesmo site e conta num processo só

// A GPU pode ser desligada no menu Economia (vale ao reiniciar).
try {
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'deck.json'), 'utf8'));
  if (saved?.perf?.gpu === false) app.disableHardwareAcceleration();
} catch { }

// O user agent padrão leva "Electron/x" e o nome do app; fica o do Chrome.
app.userAgentFallback = require('./deck').cleanUserAgent(app.userAgentFallback);

// Um deck aberto por vez: dois usariam as mesmas contas e o mesmo deck.json.
if (!process.env.DECK_DATA_DIR && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = global.deck?.win;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    const { Deck } = require('./deck');
    const { Automation } = require('./automation');
    const { Metrics } = require('./metrics');
    const { Hunt } = require('./hunt');
    const { Menus } = require('./menus');
    const { Ipc } = require('./ipc');
    const { Windows } = require('./windows');
    const { Control } = require('./control');

    const deck = new Deck(dataDir);
    global.deck = deck;
    const m = deck.modules;
    m.windows = new Windows(deck);
    m.automation = new Automation(deck);
    m.metrics = new Metrics(deck);
    m.hunt = new Hunt(deck);
    m.menus = new Menus(deck);
    m.control = new Control(deck);
    m.ipc = new Ipc(deck);
    m.ipc.install();
    m.hunt.load();

    deck.start();
    m.metrics.start();
    m.hunt.updateLater();
    m.control.start();
    if (process.env.DECK_SELFTEST) require('./selftest').run(deck, process.env.DECK_SELFTEST);
    // Para testes: fecha pelo caminho normal depois de N segundos.
    if (process.env.DECK_QUIT_AFTER) setTimeout(() => app.quit(), Number(process.env.DECK_QUIT_AFTER) * 1000);
  }).catch((err) => {
    console.error('[deck] não iniciou:', err);
    dialog.showErrorBox(APP_NAME, String(err?.stack || err));
    app.exit(1);
  });

  app.on('before-quit', () => {
    if (!global.deck) return;
    global.deck.quitting = true;
    global.deck.saveWindow();
    global.deck.modules.control?.stop();
    global.deck.google.stop();
  });
  // Fechado pelo sistema (desligar, encerrar tarefa): sai pelo caminho normal e salva a janela.
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.quit());
  app.on('window-all-closed', () => app.quit());
}
