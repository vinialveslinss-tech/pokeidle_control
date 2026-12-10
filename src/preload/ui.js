'use strict';
// Preload das janelas do próprio app (barra e recompra).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deckApi', {
  invoke: (name, ...args) => ipcRenderer.invoke('ui:' + String(name), ...args),
  on: (event, cb) => {
    const channel = 'ev:' + String(event);
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
