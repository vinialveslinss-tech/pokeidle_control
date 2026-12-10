'use strict';
// A ponte entre as páginas e o deck. Páginas do jogo só falam três coisas (relatório, eco, wishlist), e
// a conta é sempre a do webContents que mandou, nunca o que a página diz. As janelas do deck (ui:*) são
// conferidas pela lista de webContents do próprio deck.

const { ipcMain, clipboard, shell } = require('electron');

const compactReport = (r) => ({
  gold: typeof r.gold === 'number' ? r.gold : null,
  nick: typeof r.nick === 'string' ? r.nick.slice(0, 40) : null,
  connected: !!r.connected,
  login: !!r.login,
  ultra: ['on', 'chosen', 'off', 'out'].includes(r.ultra) ? r.ultra : null,
  restock: r.restock ? {
    on: !!r.restock.on, connected: !!r.restock.connected, paused: !!r.restock.paused,
    last: Array.isArray(r.restock.log) && r.restock.log.length ? String(r.restock.log[r.restock.log.length - 1]).slice(0, 160) : null,
  } : null,
});

class Ipc {
  constructor(deck) {
    this.deck = deck;
    this.sentReports = new Map();
  }

  get m() {
    return this.deck.modules;
  }

  ui(name, fn) {
    ipcMain.handle('ui:' + name, async (e, ...args) => {
      if (!this.deck.isUi(e.sender)) throw new Error('janela desconhecida');
      return fn(...args);
    });
  }

  install() {
    const deck = this.deck;

    // ---------- páginas do jogo ----------

    ipcMain.on('deck:game-init', (e) => {
      const id = deck.idOf(e.sender);
      e.returnValue = id ? { scripts: this.m.automation.gameScripts(id) } : null;
    });

    ipcMain.on('deck:report', (e, report) => {
      const id = deck.idOf(e.sender);
      if (!id || !report || typeof report !== 'object') return;
      deck.rt(id).report = report;
      this.m.automation.onReport(id, report);
      const compact = compactReport(report);
      const json = JSON.stringify(compact);
      if (this.sentReports.get(id) !== json) {
        this.sentReports.set(id, json);
        deck.sendUi('report', { id, report: compact });
      }
    });

    ipcMain.on('deck:click', (e, click) => {
      const id = deck.idOf(e.sender);
      if (id) this.m.automation.echoFrom(id, click);
    });

    ipcMain.handle('deck:wishlist', (e) => {
      if (!deck.idOf(e.sender)) throw new Error('página desconhecida');
      return this.m.hunt.wishlist();
    });

    // ---------- barra do deck ----------

    this.ui('state', () => ({
      view: deck.computeView(),
      reports: Object.fromEntries([...deck.runtime.entries()].filter(([, r]) => r.report).map(([id, r]) => [id, compactReport(r.report)])),
      metrics: this.m.metrics.last,
    }));

    // A barra só precisa saber que terminou (janelas e afins não atravessam a ponte).
    this.ui('action', async (action, arg) => { await this.action(action, arg); });

    this.ui('menu', (kind, x, y, id) => {
      if (kind === 'deck') this.m.menus.deckMenu(x, y);
      else if (kind === 'account') this.m.menus.accountMenu(id, x, y);
      else if (kind === 'layout') this.m.menus.popup(this.m.menus.layoutItems(), x, y);
      else if (kind === 'zoom') this.m.menus.popup(this.m.menus.zoomItems(), x, y);
      else if (kind === 'perf') this.m.menus.popup(this.m.menus.perfItems(), x, y);
    });

    this.ui('rename', (id, name) => deck.rename(id, name));
    this.ui('swap', (a, b) => deck.swap(a, b));
    this.ui('select', (id) => deck.select(id));

    // ---------- recompra ----------

    this.ui('restock-get', (id) => this.m.automation.restockInfo(id));
    this.ui('restock-set', (id, config) => this.m.automation.setRestock(id, config));

    // ---------- acesso de IA ----------

    this.ui('ia-get', () => this.m.control.info());
    this.ui('ia-set', (patch) => this.m.control.set(patch && typeof patch === 'object' ? patch : {}));
    this.ui('ia-open-log', () => shell.openPath(this.m.control.logFile));
    this.ui('copy', (text) => clipboard.writeText(String(text ?? '')));

    // ---------- piloto automático e gerente IA ----------

    const obj = (x) => (x && typeof x === 'object' ? x : {});
    this.ui('pilot-get', () => this.m.control.pilot.info());
    this.ui('pilot-set', (patch) => this.m.control.pilot.set(obj(patch)));
    this.ui('pilot-defaults', () => require('./store').defaultPlan());
    this.ui('manager-get', () => this.m.control.manager.info());
    this.ui('manager-set', (patch) => this.m.control.manager.set(obj(patch)));
    this.ui('manager-run', async () => { this.m.control.manager.runNow('manual'); });
  }

  action(action, arg) {
    const deck = this.deck;
    const [scope, verb, id] = String(action).split(':');
    if (scope === 'deck') {
      switch (verb) {
        case 'add': return deck.add();
        case 'layout': return deck.setLayout(id);
        case 'zoom': return deck.zoom(id === 'in' ? 1 : id === 'out' ? -1 : 0);
        case 'fullscreen': return deck.toggleFullscreen();
        case 'ultra': return this.m.automation.setUltra(!deck.config.ultra);
        case 'motion': return this.m.automation.setReduceMotion(!deck.config.reduceMotion);
        case 'echo': return deck.setEcho(!deck.echo);
        case 'data': return deck.openDataDir();
        case 'ia': return this.openIa();
      }
    } else if (scope === 'acc' && deck.store.account(id)) {
      switch (verb) {
        case 'focus': return deck.toggleFocus(id);
        case 'reload': return deck.reload(id);
        case 'mute': return deck.toggleMute(id);
        case 'power': return deck.setOff(id, !deck.store.account(id).off);
        case 'restock': return this.m.automation.openRestock(id);
        case 'remove': return deck.confirmRemove(id);
        case 'inspect': return deck.inspect(id);
      }
    }
    return null;
  }

  openIa() {
    return this.m.windows.open('ia.html', {}, { title: 'IA e piloto — PokeIdle Control', width: 860, height: 900, minWidth: 600, minHeight: 500 });
  }
}

module.exports = { Ipc };
