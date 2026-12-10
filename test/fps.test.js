'use strict';
// O limitador de quadros roda num "window" falso: limita, cancela e libera sem perder pedidos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function fakeWindow() {
  let id = 0;
  const pending = new Map();
  const win = {
    requestAnimationFrame: (cb) => { pending.set(++id, cb); return id; },
    cancelAnimationFrame: (i) => pending.delete(i),
    flushFrame: (ts) => { const cbs = [...pending.values()]; pending.clear(); cbs.forEach((cb) => cb(ts)); },
    pendingCount: () => pending.size,
  };
  win.top = win;
  return win;
}

function load(fps) {
  const win = fakeWindow();
  const code = fs.readFileSync(path.join(__dirname, '../src/inject/fps.js'), 'utf8').replaceAll('__DECK_FPS__', String(fps));
  new Function('window', 'performance', 'setTimeout', 'clearTimeout', code)(win, performance, setTimeout, clearTimeout);
  return win;
}

test('sem limite usa o requestAnimationFrame nativo', () => {
  const win = load(0);
  let ran = 0;
  win.requestAnimationFrame(() => ran++);
  win.flushFrame(1);
  assert.equal(ran, 1);
});

test('com limite, vários pedidos saem juntos num quadro e cancelar funciona', async () => {
  const win = load(10);
  let a = 0, b = 0;
  win.requestAnimationFrame(() => a++);
  const id = win.requestAnimationFrame(() => b++);
  assert.ok(id < 0);
  win.cancelAnimationFrame(id);
  await new Promise((r) => setTimeout(r, 5));
  win.flushFrame(1);
  assert.equal(a, 1);
  assert.equal(b, 0);
  // O próximo quadro espera ~100 ms (10 por segundo).
  win.requestAnimationFrame(() => a++);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(win.pendingCount(), 0, 'não pediu quadro antes da hora');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(win.pendingCount(), 1);
  win.flushFrame(2);
  assert.equal(a, 2);
});

test('trocar para sem limite libera a fila', async () => {
  const win = load(1);
  let ran = 0;
  win.requestAnimationFrame(() => ran++);
  await new Promise((r) => setTimeout(r, 5));
  win.flushFrame(1);
  win.requestAnimationFrame(() => ran++);
  win.__deckFps.set(0);
  win.flushFrame(2);
  assert.equal(ran, 2);
});
