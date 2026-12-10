'use strict';
// As janelas auxiliares do app (hoje, a recompra de cada conta). Cada uma é
// uma página local com a ponte `deckApi`; abrir de novo só traz a que já está aberta para a frente.

const { BrowserWindow } = require('electron');
const path = require('path');
const { UI_DIR, PRELOAD_UI } = require('./deck');

class Windows {
  constructor(deck) {
    this.deck = deck;
    this.open_ = new Map(); // chave → BrowserWindow
  }

  open(file, query = {}, options = {}) {
    const key = file + JSON.stringify(query);
    const existing = this.open_.get(key);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return existing;
    }
    const win = new BrowserWindow({
      width: 800, height: 600, center: true, show: false, autoHideMenuBar: true,
      backgroundColor: '#0f1115', minimizable: true,
      ...options,
      webPreferences: { preload: PRELOAD_UI, sandbox: true, contextIsolation: true, spellcheck: false },
    });
    win.setMenu(null);
    this.deck.registerUi(win.webContents);
    this.deck.wireShortcuts(win.webContents);
    win.loadFile(path.join(UI_DIR, file), { query });
    win.once('ready-to-show', () => win.show());
    this.open_.set(key, win);
    win.on('closed', () => this.open_.delete(key));
    return win;
  }

  /** Manda um evento para toda janela auxiliar aberta com este arquivo. */
  broadcast(file, event, payload) {
    for (const [key, win] of this.open_) {
      if (!this.deck.quitting && key.startsWith(file) && !win.isDestroyed()) win.webContents.send('ev:' + event, payload);
    }
  }

  isOpen(file) {
    return [...this.open_.entries()].some(([key, win]) => key.startsWith(file) && !win.isDestroyed());
  }
}

module.exports = { Windows };
