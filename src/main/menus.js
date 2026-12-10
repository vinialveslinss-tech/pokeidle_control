'use strict';
// Menus nativos. HTML não desenha por cima das páginas das contas, então nada disso pode ser um dropdown
// da barra: são menus do sistema, abertos onde o botão foi clicado.

const { Menu, dialog, app } = require('electron');
const { ZOOM_LEVELS, MAX_ACCOUNTS } = require('./store');

const FPS_FOCUS = [0, 60, 30, 20];
const FPS_GRID = [30, 20, 15, 12, 8, 5];
const MEM_GUARD = [0, 800, 1200, 1600, 2000, 3000];
const fpsLabel = (n) => (n ? `${n} quadros/s` : 'Sem limite');

class Menus {
  constructor(deck) {
    this.deck = deck;
  }

  get m() {
    return this.deck.modules;
  }

  popup(template, x, y) {
    const win = this.deck.win;
    if (!win) return;
    Menu.buildFromTemplate(template).popup({ window: win, x: Math.round(x), y: Math.round(y) });
  }

  layoutItems() {
    const c = this.deck.config;
    return [
      { label: 'Grade', type: 'radio', checked: c.layout === 'grid', accelerator: 'CmdOrCtrl+1', click: () => this.deck.setLayout('grid') },
      { label: 'Colunas', type: 'radio', checked: c.layout === 'columns', accelerator: 'CmdOrCtrl+2', click: () => this.deck.setLayout('columns') },
      { label: 'Uma ampliada', type: 'radio', checked: c.layout === 'focus', accelerator: 'CmdOrCtrl+3', click: () => this.deck.setLayout('focus') },
      { type: 'separator' },
      { label: 'Duas contas empilhadas', type: 'checkbox', checked: c.stacked, enabled: c.accounts.length === 2, click: (i) => this.deck.setStacked(i.checked) },
    ];
  }

  zoomItems() {
    const c = this.deck.config;
    return [
      ...ZOOM_LEVELS.map((z) => ({ label: `${Math.round(z * 100)}%`, type: 'radio', checked: Math.abs(c.zoom - z) < 0.001, click: () => this.deck.setZoom(z) })),
      { type: 'separator' },
      { label: 'Aumentar o zoom', accelerator: 'CmdOrCtrl+=', click: () => this.deck.zoom(1) },
      { label: 'Diminuir o zoom', accelerator: 'CmdOrCtrl+-', click: () => this.deck.zoom(-1) },
      { label: 'Zoom 100%', accelerator: 'CmdOrCtrl+0', click: () => this.deck.zoom(0) },
    ];
  }

  perfItems() {
    const p = this.deck.config.perf;
    const set = (patch) => this.m.automation.setPerf(patch);
    return [
      { label: 'Conta em destaque (ampliada/selecionada)', submenu: FPS_FOCUS.map((n) => ({ label: fpsLabel(n), type: 'radio', checked: p.fpsFocus === n, click: () => set({ fpsFocus: n }) })) },
      { label: 'Outras contas visíveis', submenu: FPS_GRID.map((n) => ({ label: fpsLabel(n), type: 'radio', checked: p.fpsGrid === n, click: () => set({ fpsGrid: n }) })) },
      { type: 'separator' },
      { label: 'ULTRA automático nas contas escondidas', type: 'checkbox', checked: p.ultraHidden, click: (i) => set({ ultraHidden: i.checked }) },
      { label: 'ULTRA também nas visíveis não selecionadas', type: 'checkbox', checked: p.ultraGridOthers, click: (i) => set({ ultraGridOthers: i.checked }) },
      { type: 'separator' },
      {
        label: 'Guarda de memória (recarrega a conta que passar de…)',
        submenu: MEM_GUARD.map((n) => ({ label: n ? `${n} MB` : 'Desligado', type: 'radio', checked: p.memGuardMb === n, click: () => set({ memGuardMb: n }) })),
      },
      { label: 'Usar a GPU (reinicia o app)', type: 'checkbox', checked: p.gpu, click: (i) => this.setGpu(i.checked) },
    ];
  }

  async setGpu(on) {
    this.m.automation.setPerf({ gpu: on });
    const { response } = await dialog.showMessageBox(this.deck.win, {
      type: 'question', buttons: ['Reiniciar agora', 'Depois'], defaultId: 0, cancelId: 1, noLink: true,
      title: 'GPU', message: on ? 'Ligar a GPU vale ao reiniciar o app.' : 'Desligar a GPU vale ao reiniciar o app.',
      detail: 'Sem GPU some o processo de vídeo (~150–250 MB de RAM), mas o desenho passa para o processador. Com ULTRA e FPS baixos quase não há o que desenhar.',
    });
    if (response === 0) {
      this.deck.saveWindow();
      app.relaunch();
      app.exit(0);
    }
  }

  deckMenu(x, y) {
    const c = this.deck.config;
    const removed = c.removed.map((a) => ({ label: a.name, click: () => this.deck.restore(a.id) }));
    this.popup([
      { label: '+ Nova conta', accelerator: 'CmdOrCtrl+N', enabled: c.accounts.length < MAX_ACCOUNTS, click: () => this.deck.add() },
      { label: 'Restaurar conta removida', enabled: removed.length > 0 && c.accounts.length < MAX_ACCOUNTS, submenu: removed.length ? removed : [{ label: '—', enabled: false }] },
      { type: 'separator' },
      { label: 'Layout', submenu: this.layoutItems() },
      { label: 'Zoom das contas', submenu: this.zoomItems() },
      { label: 'Tela cheia', accelerator: 'F11', click: () => this.deck.toggleFullscreen() },
      { type: 'separator' },
      { label: 'ULTRA em todas as contas', type: 'checkbox', checked: c.ultra, click: (i) => this.m.automation.setUltra(i.checked) },
      { label: 'Menos animações', type: 'checkbox', checked: c.reduceMotion, click: (i) => this.m.automation.setReduceMotion(i.checked) },
      { label: 'Eco (repetir cliques nas outras contas)', type: 'checkbox', checked: this.deck.echo, click: (i) => this.deck.setEcho(i.checked) },
      { label: 'Economia', submenu: this.perfItems() },
      { label: 'IA e piloto automático…', click: () => this.m.ipc.openIa() },
      { type: 'separator' },
      { label: c.hunt ? 'Onde caçar (/hunt) — ligado' : 'Onde caçar (/hunt)', type: 'checkbox', checked: c.hunt, click: (i) => this.setHunt(i.checked) },
      { type: 'separator' },
      { label: 'Abrir a pasta de dados', click: () => this.deck.openDataDir() },
    ], x, y);
  }

  async setHunt(on) {
    try {
      await this.m.hunt.set(on);
    } catch (err) {
      dialog.showMessageBox(this.deck.win, { type: 'warning', title: 'Onde caçar (/hunt)', message: `Não deu para baixar a extensão /hunt: ${err.message}` });
    }
  }

  accountMenu(id, x, y) {
    const c = this.deck.config;
    const account = c.accounts.find((a) => a.id === id);
    if (!account) return;
    const others = c.accounts.filter((a) => a.id !== id);
    const focused = c.layout === 'focus' && c.focused === id;
    this.popup([
      { label: focused ? 'Voltar para a grade' : 'Ampliar esta conta', click: () => this.deck.toggleFocus(id) },
      { label: 'Recarregar a página', accelerator: 'F5', enabled: !account.off, click: () => this.deck.reload(id) },
      { label: account.muted ? 'Ligar o som' : 'Silenciar', click: () => this.deck.toggleMute(id) },
      { label: account.off ? 'Ligar a conta' : 'Desligar a conta (fecha a página, não gasta nada)', click: () => this.deck.setOff(id, !account.off) },
      { type: 'separator' },
      { label: 'Renomear…', click: () => this.deck.sendUi('rename', { id }) },
      { label: 'Recompra…', click: () => this.m.automation.openRestock(id) },
      { label: 'Esquecer o Google desta conta (login pelo navegador)', enabled: this.deck.google.has(id), click: () => this.deck.forgetGoogle(id) },
      { label: 'Trocar de lugar com', enabled: others.length > 0, submenu: others.length ? others.map((o) => ({ label: o.name, click: () => this.deck.swap(id, o.id) })) : [{ label: '—', enabled: false }] },
      { type: 'separator' },
      { label: 'Inspecionar página', accelerator: 'CmdOrCtrl+Shift+I', enabled: !account.off, click: () => this.deck.inspect(id) },
      { label: 'Remover conta…', enabled: c.accounts.length > 1, click: () => this.deck.confirmRemove(id) },
    ], x, y);
  }
}

module.exports = { Menus };
