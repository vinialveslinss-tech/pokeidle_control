'use strict';
// O deck: a janela, a página de cada conta e o lugar de cada uma.
//
// Diferença central para o original no Windows: lá cada conta tinha a própria pasta do WebView2, ou seja,
// um navegador inteiro por conta (processo principal + GPU + rede + utilitários, x4). Aqui todas as contas
// vivem num navegador só, cada uma numa partição isolada (cookies, localStorage e login separados): um
// processo de GPU, um de rede e um renderizador por conta.

const { BrowserWindow, WebContentsView, screen, session, dialog, shell, app } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store, MAX_ACCOUNTS } = require('./store');
const layout = require('./layout');
const { GoogleLogin } = require('./googleLogin');

const GAME_URL = 'https://pokeidle.io/app';
const GAME_HOST = 'pokeidle.io';
const TOP_BAR = 46;
const BOTTOM_BAR = 28;
const HEADER = 32;
const GAP = 4;
const DEFAULT_SIZE = { width: 1400, height: 900 };

const ROOT = path.join(__dirname, '..');
const UI_DIR = path.join(ROOT, 'ui');
const PRELOAD_GAME = path.join(ROOT, 'preload', 'game.js');
const PRELOAD_UI = path.join(ROOT, 'preload', 'ui.js');

const partitionOf = (id) => `persist:acc-${id}`;

/** O user agent do Chrome, sem as marcas "Electron/x" e do app (alguns sites recusam navegador "estranho"). */
function cleanUserAgent(ua) {
  return ua.replace(/\s(?!Chrome\/|Safari\/|AppleWebKit\/|Mozilla\/)[\w.-]+\/[\w.-]+/g, '');
}

class Deck {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.store = new Store(path.join(dataDir, 'deck.json'));
    this.win = null;
    this.views = new Map(); // id → WebContentsView
    this.byWc = new Map(); // webContents.id → id
    this.runtime = new Map(); // id → { status, startedAt, report, state, fps, ultraWanted }
    this.uiContents = new Set(); // webContents das janelas do deck
    this.sessionsReady = new Set();
    this.echo = false;
    this.appliedZoom = new Map();
    this.windowBounds = null;
    this.modules = {}; // automation, metrics, hunt, menus (ligados em main.js)
    this.refreshTimer = null;
    // O Google não deixa entrar dentro do Electron: o login com Google acontece no Chrome/Edge,
    // com um perfil de navegador por conta (login-navegador/<id>).
    const loginRoot = path.join(dataDir, 'login-navegador');
    // Versão anterior: um perfil só, para todas as contas (fazia uma conta entrar no Google da outra).
    if (fs.existsSync(path.join(loginRoot, 'Local State')) && !fs.existsSync(path.join(loginRoot, 'lockfile'))) {
      try { fs.rmSync(loginRoot, { recursive: true, force: true }); } catch { }
    }
    this.google = new GoogleLogin({
      profileOf: (id) => path.join(loginRoot, id),
      note: (id, text) => this.note(id, text),
      tell: (id, text) => this.tellLogin(id, text),
      apply: (id, data) => this.applyLoginSession(id, data),
    });
  }

  get config() {
    return this.store.config;
  }

  // ---------- estado ----------

  rt(id) {
    if (!this.runtime.has(id)) this.runtime.set(id, { status: 'starting', startedAt: null, report: null, state: 'grid', fps: null, ultraWanted: null });
    return this.runtime.get(id);
  }

  idOf(webContents) {
    return this.byWc.get(webContents.id) || null;
  }

  view(id) {
    return this.views.get(id) || null;
  }

  gameViews() {
    return [...this.views.entries()].map(([id, view]) => ({ id, view, wc: view.webContents })).filter((v) => !v.wc.isDestroyed());
  }

  onGame(wc) {
    try {
      return new URL(wc.getURL()).hostname === GAME_HOST;
    } catch {
      return false;
    }
  }

  // ---------- sessões ----------

  prepareSession(ses) {
    if (this.sessionsReady.has(ses)) return ses;
    this.sessionsReady.add(ses);
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
    ses.setSpellCheckerEnabled(false);
    // Notificações e afins: o jogo não precisa; o resto (áudio, tela cheia) segue o padrão.
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['fullscreen', 'clipboard-sanitized-write', 'media'].includes(permission));
    });
    return ses;
  }

  sessionOf(id) {
    return this.prepareSession(session.fromPartition(partitionOf(id)));
  }

  // ---------- janela ----------

  start() {
    this.purgePending();
    const c = this.config;
    const bounds = c.window && this.fitsAMonitor(c.window) ? c.window : null;
    this.win = new BrowserWindow({
      ...(bounds ? { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) } : DEFAULT_SIZE),
      minWidth: 480,
      minHeight: 360,
      show: false,
      title: 'PokeIdle Control',
      backgroundColor: '#0f1115',
      autoHideMenuBar: true,
      webPreferences: { preload: PRELOAD_UI, sandbox: true, contextIsolation: true, spellcheck: false, backgroundThrottling: true },
    });
    this.win.setMenu(null);
    this.registerUi(this.win.webContents);
    this.win.loadFile(path.join(UI_DIR, 'deck.html'));
    // Se a barra do deck cair, recarrega só ela; as contas seguem rodando.
    this.win.webContents.on('render-process-gone', (_e, d) => {
      if (this.quitting) return;
      console.error('[deck] a barra do deck caiu (' + d.reason + '); recarregando');
      setTimeout(() => this.win && !this.win.isDestroyed() && this.win.webContents.reload(), 1000);
    });
    this.wireShortcuts(this.win.webContents);

    for (const account of c.accounts.filter((a) => !a.off)) this.spawn(account);
    if (c.maximized) this.win.maximize();
    this.win.once('ready-to-show', () => this.win.show());

    const relayout = () => this.scheduleRefresh();
    for (const ev of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) this.win.on(ev, relayout);
    for (const ev of ['minimize', 'restore', 'show', 'hide']) this.win.on(ev, () => this.refresh());
    this.win.on('resize', () => this.rememberBounds());
    this.win.on('move', () => this.rememberBounds());
    this.win.on('close', () => this.saveWindow());
    this.win.on('closed', () => {
      this.win = null;
      app.quit();
    });
    this.refresh();
  }

  registerUi(wc) {
    this.uiContents.add(wc.id);
    wc.once('destroyed', () => this.uiContents.delete(wc.id));
  }

  isUi(wc) {
    return this.uiContents.has(wc.id);
  }

  fitsAMonitor(b) {
    return screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
    });
  }

  rememberBounds() {
    if (!this.win || this.win.isMaximized() || this.win.isMinimized() || this.win.isFullScreen()) return;
    this.windowBounds = this.win.getBounds();
  }

  saveWindow() {
    if (!this.win) return;
    const maximized = this.win.isMaximized();
    const bounds = this.windowBounds;
    this.store.update((c) => {
      c.maximized = maximized;
      if (bounds) c.window = bounds;
    });
  }

  // ---------- contas ----------

  spawn(account) {
    if (!this.win || this.views.has(account.id)) return this.views.get(account.id);
    const id = account.id;
    const view = new WebContentsView({
      webPreferences: {
        partition: partitionOf(id),
        preload: PRELOAD_GAME,
        sandbox: true,
        contextIsolation: true,
        // Escondida, a página deixa de desenhar (zero GPU/CPU de pintura). Os timers do jogo continuam no
        // ritmo normal por causa das chaves do Chromium em main.js, e o socket não depende deles.
        backgroundThrottling: true,
        spellcheck: false,
        enableWebSQL: false,
      },
    });
    this.sessionOf(id);
    view.setBackgroundColor('#0f1115');
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    const wc = view.webContents;
    this.views.set(id, view);
    this.byWc.set(wc.id, id);
    this.runtime.set(id, { status: 'starting', startedAt: null, report: null, state: 'grid', fps: null, ultraWanted: null });
    this.appliedZoom.delete(id);

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument || !/^https:/.test(details.url)) return;
      this.rt(id).status = 'loading';
      this.scheduleRefresh();
    });
    wc.on('did-finish-load', () => {
      if (!/^https:/.test(wc.getURL())) return;
      const r = this.rt(id);
      r.status = 'ok';
      r.startedAt ??= Date.now();
      r.fps = null;
      r.ultraWanted = null;
      this.appliedZoom.delete(id);
      if (this.onGame(wc)) this.modules.automation?.onGameLoaded(id);
      this.scheduleRefresh();
    });
    // "Sair da página?" do site não pode travar o fechamento do app nem o recarregar.
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.on('will-navigate', (e, legacyUrl) => {
      const url = e.url || legacyUrl;
      if (!this.google.wants(url)) return;
      e.preventDefault();
      this.google.start(id);
    });
    wc.on('render-process-gone', (_e, details) => {
      if (this.quitting) return; // fechar o app derruba as páginas; não é queda
      console.error(`[deck] a página de ${account.name} caiu (${details.reason}); recarregando em 3 s`);
      this.note(id, 'a página caiu; recarregando');
      setTimeout(() => !wc.isDestroyed() && wc.reload(), 3000);
    });
    wc.on('focus', () => this.select(id));
    wc.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/.test(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1000, height: 780, autoHideMenuBar: true, title: new URL(url).hostname,
          webPreferences: { partition: partitionOf(id), sandbox: true, contextIsolation: true, spellcheck: false },
        },
      };
    });
    this.wireShortcuts(wc, id);
    if (account.muted) wc.setAudioMuted(true);
    wc.loadURL(GAME_URL);
    return view;
  }

  destroyView(id) {
    const view = this.views.get(id);
    if (!view) return;
    this.views.delete(id);
    this.byWc.delete(view.webContents.id);
    try {
      this.win?.contentView.removeChildView(view);
    } catch { }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  add() {
    const account = this.store.update((c) => {
      if (c.accounts.length >= MAX_ACCOUNTS) return null;
      const a = Store.newAccount(c);
      c.accounts.push(a);
      return a;
    });
    if (!account) return null;
    this.spawn(account);
    this.refresh();
    this.sendUi('rename', { id: account.id }); // a barra abre o campo do nome
    return account.id;
  }

  restore(id) {
    const account = this.store.update((c) => {
      if (c.accounts.length >= MAX_ACCOUNTS) return null;
      const i = c.removed.findIndex((a) => a.id === id);
      if (i < 0) return null;
      const [a] = c.removed.splice(i, 1);
      c.accounts.push(a);
      return a;
    });
    if (!account) return;
    if (!account.off) this.spawn(account);
    this.refresh();
  }

  async confirmRemove(id) {
    const account = this.store.account(id);
    if (!account || this.config.accounts.length <= 1) return;
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'warning',
      title: 'Remover conta',
      message: `Remover "${account.name}" do PokeIdle Control?`,
      detail: 'Apagar os dados tira o login e os cookies dessa conta deste PC. Mantendo, ela volta com o login em ⋯ → Restaurar conta removida.',
      buttons: ['Remover e apagar dados', 'Remover e manter dados', 'Cancelar'],
      cancelId: 2,
      defaultId: 2,
      noLink: true,
    });
    if (response === 0) this.remove(id, true);
    else if (response === 1) this.remove(id, false);
  }

  remove(id, deleteData) {
    const account = this.store.update((c) => {
      if (c.accounts.length <= 1) return null;
      const i = c.accounts.findIndex((a) => a.id === id);
      if (i < 0) return null;
      const [a] = c.accounts.splice(i, 1);
      if (deleteData) c.pendingDelete.push(id);
      else c.removed.push(a);
      if (c.selected === id) c.selected = null;
      Store.fixFocus(c);
      return a;
    });
    if (!account) return;
    this.destroyView(id);
    this.runtime.delete(id);
    if (deleteData) {
      this.google.forget(id).catch(() => { });
      session.fromPartition(partitionOf(id)).clearStorageData().catch(() => { });
      session.fromPartition(partitionOf(id)).clearCache().catch(() => { });
    }
    this.refresh();
  }

  /** Apaga do disco as partições das contas removidas com "apagar dados" (só dá com elas fechadas). */
  purgePending() {
    const pending = this.config.pendingDelete.slice();
    for (const id of pending) {
      const dir = path.join(app.getPath('userData'), 'Partitions', `acc-${id}`);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(path.join(this.dataDir, 'login-navegador', id), { recursive: true, force: true });
        this.store.update((c) => { c.pendingDelete = c.pendingDelete.filter((p) => p !== id); });
      } catch (err) {
        console.error('[deck] partição', id, 'fica para a próxima:', err.message);
      }
    }
  }

  swap(a, b) {
    this.store.update((c) => {
      const i = c.accounts.findIndex((x) => x.id === a);
      const j = c.accounts.findIndex((x) => x.id === b);
      if (i >= 0 && j >= 0) [c.accounts[i], c.accounts[j]] = [c.accounts[j], c.accounts[i]];
    });
    this.refresh();
  }

  rename(id, name) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return;
    this.store.update((c) => {
      const a = c.accounts.find((x) => x.id === id);
      if (a) a.name = name;
    });
    this.refresh();
  }

  /** Desligada, a página fecha de vez (o renderizador some); a conta continua no deck. */
  setOff(id, off) {
    const account = this.store.update((c) => {
      const a = c.accounts.find((x) => x.id === id);
      if (a) a.off = off;
      return a;
    });
    if (!account) return;
    if (off) {
      this.destroyView(id);
      this.runtime.delete(id);
    } else {
      this.spawn(account);
    }
    this.refresh();
  }

  toggleMute(id) {
    const muted = this.store.update((c) => {
      const a = c.accounts.find((x) => x.id === id);
      if (!a) return null;
      a.muted = !a.muted;
      return a.muted;
    });
    const view = this.view(id);
    if (muted !== null && view) view.webContents.setAudioMuted(muted);
    this.refresh();
  }

  reload(id) {
    const view = this.view(id);
    if (!view) return;
    this.rt(id).startedAt = null;
    view.webContents.reload();
  }

  inspect(id) {
    this.view(id)?.webContents.openDevTools({ mode: 'detach' });
  }

  /** Recria a página de cada conta ligada (os scripts do deck só entram quando a página nasce). */
  respawnAll() {
    for (const account of this.config.accounts.filter((a) => !a.off)) {
      this.destroyView(account.id);
      this.spawn(account);
    }
    this.refresh();
  }

  /** A conta "ativa" (a última clicada): recebe o FPS de destaque. Só em memória; vai ao disco junto da próxima mudança. */
  select(id) {
    if (this.config.selected === id) return;
    this.config.selected = id;
    this.refresh();
  }

  // ---------- layout ----------

  hiddenWindow() {
    return !this.win || this.win.isMinimized() || !this.win.isVisible();
  }

  computeView() {
    if (!this.win) return null;
    const [width, height] = this.win.getContentSize();
    const c = this.config;
    const area = { x: 0, y: TOP_BAR, w: width, h: Math.max(0, height - TOP_BAR - BOTTOM_BAR) };
    const focusedIndex = c.focused ? c.accounts.findIndex((a) => a.id === c.focused) : -1;
    const rects = layout.arrange(c.layout, c.accounts.length, focusedIndex, area, c.stacked, GAP);
    const windowHidden = this.hiddenWindow();
    const visibleIds = c.accounts.filter((a, i) => !a.off && rects[i]).map((a) => a.id);
    const panes = c.accounts.map((a, i) => {
      const r = this.runtime.get(a.id);
      const rect = rects[i] || null;
      let state;
      if (a.off) state = 'off';
      else if (!rect || windowHidden) state = 'hidden';
      else if (c.layout === 'focus' || visibleIds.length === 1 || c.selected === a.id) state = 'focus';
      else state = 'grid';
      return {
        id: a.id,
        name: a.name,
        off: a.off,
        muted: a.muted,
        status: a.off ? 'off' : r?.status || 'starting',
        startedAt: r?.startedAt || null,
        focused: c.layout === 'focus' && c.focused === a.id,
        selected: c.selected === a.id,
        restockOn: a.restock.on,
        state,
        rect,
      };
    });
    return {
      panes,
      layout: c.layout,
      zoom: c.zoom,
      stacked: c.stacked,
      canAdd: c.accounts.length < MAX_ACCOUNTS,
      removed: c.removed.length,
      fullscreen: this.win.isFullScreen(),
      ultra: c.ultra,
      reduceMotion: c.reduceMotion,
      echo: this.echo,
      hunt: c.hunt,
      perf: c.perf,
      ai: this.modules.control ? {
        enabled: c.control.enabled, listening: this.modules.control.status.listening, paused: c.control.paused, error: !!this.modules.control.status.error,
        pilot: c.accounts.filter((a) => !a.off && c.pilot.on[a.id]).length, manager: !!c.manager.on,
      } : null,
      header: HEADER,
      topBar: TOP_BAR,
      bottomBar: BOTTOM_BAR,
    };
  }

  scheduleRefresh() {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.refresh();
    }, 16);
  }

  /** Põe cada página no lugar (ou esconde), aplica zoom e o perfil de economia, e avisa a barra. */
  refresh() {
    if (!this.win || this.win.isDestroyed()) return;
    const view = this.computeView();
    if (!view) return;
    for (const pane of view.panes) {
      const v = this.views.get(pane.id);
      if (!v) continue;
      if (pane.rect && !pane.off) {
        const r = pane.rect;
        v.setBounds({ x: Math.round(r.x), y: Math.round(r.y + HEADER), width: Math.max(0, Math.round(r.w)), height: Math.max(0, Math.round(r.h - HEADER)) });
        v.setVisible(true);
      } else {
        v.setVisible(false);
      }
      if (this.appliedZoom.get(pane.id) !== view.zoom && !v.webContents.isLoading()) {
        v.webContents.setZoomFactor(view.zoom);
        this.appliedZoom.set(pane.id, view.zoom);
      }
      const r = this.rt(pane.id);
      r.state = pane.state;
    }
    this.modules.automation?.applyProfiles(view.panes);
    this.lastView = view;
    this.sendUi('deck', view);
  }

  // ---------- comandos ----------

  setLayout(mode) {
    this.store.update((c) => Store.setLayout(c, mode));
    this.refresh();
  }

  toggleFocus(id) {
    this.store.update((c) => Store.toggleFocus(c, id));
    this.refresh();
  }

  focusIndex(i) {
    const a = this.config.accounts[i];
    if (!a) return;
    this.store.update((c) => Store.focus(c, a.id));
    this.refresh();
  }

  setStacked(on) {
    this.store.update((c) => { c.stacked = on; });
    this.refresh();
  }

  zoom(dir) {
    this.store.update((c) => {
      if (dir === 0) c.zoom = 1.0;
      else Store.stepZoom(c, dir);
    });
    this.refresh();
  }

  setZoom(level) {
    this.store.update((c) => { c.zoom = require('./store').closestZoom(level); });
    this.refresh();
  }

  toggleFullscreen() {
    if (this.win) this.win.setFullScreen(!this.win.isFullScreen());
  }

  setEcho(on) {
    this.echo = !!on;
    this.refresh();
  }

  // ---------- atalhos ----------

  /** Atalhos que valem com o foco em qualquer página (a do jogo engoliria antes). */
  wireShortcuts(wc, id = null) {
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      const key = input.key;
      let handled = true;
      if (key === 'F11') this.toggleFullscreen();
      else if (ctrl && !input.shift && (key === '=' || key === '+')) this.zoom(1);
      else if (ctrl && !input.shift && key === '-') this.zoom(-1);
      else if (ctrl && !input.shift && key === '0') this.zoom(0);
      else if (ctrl && !input.shift && key.toLowerCase() === 'n') this.add();
      else if (ctrl && !input.shift && ['1', '2', '3'].includes(key)) this.setLayout(['grid', 'columns', 'focus'][Number(key) - 1]);
      else if (ctrl && input.shift && ['1', '2', '3', '4'].includes(input.code?.replace('Digit', ''))) this.focusIndex(Number(input.code.replace('Digit', '')) - 1);
      else if (ctrl && input.shift && key.toLowerCase() === 'i' && id) this.inspect(id);
      else if (key === 'F5' && id) this.reload(id);
      else handled = false;
      if (handled) event.preventDefault();
    });
  }

  // ---------- barra do deck ----------

  sendUi(event, payload) {
    if (!this.quitting && this.win && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send('ev:' + event, payload);
    }
  }

  /** Avisa uma vez por tentativa como terminar o login com Google no navegador. */
  tellLogin(id, text) {
    const name = this.config.accounts.find((a) => a.id === id)?.name || 'Conta';
    if (!this.win || this.win.isDestroyed()) return;
    dialog.showMessageBox(this.win, { type: 'info', title: 'Login com Google', message: `${name}: login com Google`, detail: text, buttons: ['Entendi'], noLink: true }).catch(() => { });
  }

  /** "Esquecer o Google desta conta": o próximo login com Google pede a conta do Google de novo. */
  async forgetGoogle(id) {
    const ok = await this.google.forget(id).catch(() => false);
    this.note(id, ok ? 'Google esquecido: o próximo login pede a conta do Google' : 'Não deu para esquecer o Google agora; feche o navegador de login e tente de novo');
  }

  /** A sessão que o jogo criou no navegador de login: grava na conta e recarrega já logada. */
  async applyLoginSession(id, data) {
    const wc = this.views.get(id)?.webContents;
    if (!wc || wc.isDestroyed()) return false;
    let here = null;
    try { here = new URL(wc.getURL()).hostname; } catch { }
    if (here !== GAME_HOST) await wc.loadURL(GAME_URL).catch(() => { });
    if (wc.isDestroyed()) return false;
    await wc.executeJavaScript(`(() => { const d = ${JSON.stringify(data)}; for (const [k, v] of Object.entries(d)) if (typeof v === 'string') localStorage.setItem(k, v); })()`);
    wc.loadURL(GAME_URL);
    return true;
  }

  note(id, text) {
    this.sendUi('note', { id, text });
  }

  openDataDir() {
    shell.openPath(this.dataDir);
  }
}

module.exports = { Deck, GAME_URL, GAME_HOST, partitionOf, cleanUserAgent, TOP_BAR, BOTTOM_BAR, HEADER, UI_DIR, PRELOAD_UI, ROOT };
