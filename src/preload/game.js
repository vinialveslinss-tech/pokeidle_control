'use strict';
// Preload das páginas do jogo (sandbox, isolamento de contexto). Antes de qualquer script do jogo:
// 1. expõe a ponte mínima `window.__deck` (relatório, eco, wishlist da /hunt) — o deck confere quem mandou
//    pelo webContents, nunca pelo que a página diz;
// 2. roda no mundo da página os scripts do deck (recompra, relatório, eco, FPS, animações, /hunt).
// Popups do jogo herdam este preload, mas o deck não manda scripts para eles.
const { contextBridge, ipcRenderer } = require('electron');

let init = null;
try {
  init = ipcRenderer.sendSync('deck:game-init');
} catch { }

if (init && Array.isArray(init.scripts) && init.scripts.length) {
  contextBridge.exposeInMainWorld('__deck', {
    report: (r) => ipcRenderer.send('deck:report', r),
    click: (c) => ipcRenderer.send('deck:click', c),
    wishlist: () => ipcRenderer.invoke('deck:wishlist'),
  });
  for (const code of init.scripts) {
    try {
      contextBridge.executeInMainWorld({ func: new Function(code) });
    } catch (err) {
      console.error('[deck] script do deck falhou:', err);
    }
  }
}
