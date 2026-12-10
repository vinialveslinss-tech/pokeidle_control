'use strict';
// O que o deck faz dentro das páginas do jogo: scripts de início, perfil de economia (FPS e ULTRA por
// estado da conta), menos animações, eco de cliques e recompra.

const fs = require('fs');
const path = require('path');
const { BrowserWindow } = require('electron');
const { normalizeRestock } = require('./store');

const INJECT = path.join(__dirname, '..', 'inject');
const read = (f) => fs.readFileSync(path.join(INJECT, f), 'utf8');
const SCRIPTS = {
  motion: read('motion.js'),
  fps: read('fps.js'),
  echo: read('echo.js'),
  recompra: read('recompra.js'),
  report: read('report.js'),
  huntBridge: read('hunt-bridge.js'),
  control: read('control.js'),
};

const EVAL_TIMEOUT = 10_000;

// Modo ULTRA Economia do jogo: a escolha fica no localStorage ("cfg-ultra") e o jogo acende a classe
// "modo-ultra" no <html>. Liga pelo mesmo caminho do jogador (Configurações → interruptor; o jogo fecha o
// menu sozinho ao ligar) e desliga pelo "Voltar ao jogo" da caixa. Fora do jogo só fica a escolha.
const setUltraJs = (on) => `(() => {
  const on = ${on ? 'true' : 'false'};
  const ultra = () => document.documentElement.classList.contains('modo-ultra');
  if (!on) { document.querySelector('#ultra-sair')?.click(); try { localStorage.setItem('cfg-ultra', '0'); } catch {} return !ultra(); }
  if (ultra()) return true;
  const app = document.querySelector('#app');
  let chosen = false; try { chosen = localStorage.getItem('cfg-ultra') === '1'; } catch {}
  if (!app || app.classList.contains('hidden') || chosen) { try { localStorage.setItem('cfg-ultra', '1'); } catch {} return true; }
  document.querySelector('#btn-config')?.click(); document.querySelector('#cfg-ultra')?.click();
  return ultra();
})()`;

// O mesmo do original: acha o botão pelo caminho e pelo texto (ou o único com esse texto) e clica nele
// com a sequência de eventos de um mouse. false = a conta está numa tela sem esse botão.
const replayJs = (click) => `(() => {
  const m = ${JSON.stringify(click)};
  const textOf = el => String(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  let el = null;
  try { el = document.querySelector(m.path); } catch (e) { }
  if (el && textOf(el) !== m.text) el = null;
  if (!el && m.text) {
    let same = [];
    try { same = [...document.querySelectorAll(m.tag)].filter(c => textOf(c) === m.text); } catch (e) { }
    if (same.length === 1) el = same[0];
  }
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const base = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width * m.fx, clientY: r.top + r.height * m.fy };
  const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
  el.dispatchEvent(new PointerEvent('pointerup', pointer));
  el.dispatchEvent(new MouseEvent('mouseup', base));
  el.click();
  return true;
})()`;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('a página não respondeu a tempo')), ms); }),
  ]);
}

async function evalIn(wc, code, ms = EVAL_TIMEOUT) {
  if (!wc || wc.isDestroyed()) throw new Error('página fechada');
  return withTimeout(wc.executeJavaScript(code, false), ms);
}

class Automation {
  constructor(deck) {
    this.deck = deck;
    this.restockWindows = new Map(); // id → BrowserWindow
    this.lastPush = new Map();
  }

  // ---------- scripts de início ----------

  /** O FPS que a conta deve ter no estado em que está (0 = sem limite). */
  fpsFor(state) {
    const perf = this.deck.config.perf;
    return state === 'focus' ? perf.fpsFocus : perf.fpsGrid;
  }

  gameScripts(id) {
    const c = this.deck.config;
    const state = this.deck.rt(id).state;
    const scripts = [
      SCRIPTS.motion.replaceAll('__DECK_REDUCE_MOTION__', c.reduceMotion ? 'true' : 'false'),
      SCRIPTS.fps.replaceAll('__DECK_FPS__', String(this.fpsFor(state) || 0)),
      SCRIPTS.echo,
      SCRIPTS.recompra,
      SCRIPTS.report,
      SCRIPTS.control,
    ];
    const hunt = this.deck.modules.hunt?.scripts() || [];
    if (hunt.length) scripts.push(...hunt, SCRIPTS.huntBridge);
    return scripts;
  }

  /** A página do jogo terminou de carregar (inclusive quando o próprio jogo recarrega numa versão nova). */
  async onGameLoaded(id) {
    const wc = this.deck.view(id)?.webContents;
    if (!wc) return;
    const c = this.deck.config;
    await evalIn(wc, `window.__deckMotion ? window.__deckMotion.set(${c.reduceMotion}) : null`).catch(() => { });
    const r = this.deck.rt(id);
    r.fps = null;
    r.ultraWanted = null;
    this.applyProfiles(this.deck.lastView?.panes || []);
    await this.pushRestock(id);
  }

  // ---------- perfil de economia ----------

  /** ULTRA desejado para a conta: o global do deck, ou o automático pelo estado dela. */
  ultraFor(state) {
    const c = this.deck.config;
    if (c.ultra) return true;
    if (state === 'hidden' && c.perf.ultraHidden) return true;
    if (state === 'grid' && c.perf.ultraGridOthers) return true;
    return false;
  }

  /**
   * Para cada conta: FPS conforme o estado (destaque/grade) e ULTRA conforme as regras. Só age quando o
   * desejado muda, para não brigar com quem liga/desliga o ULTRA na mão dentro do jogo.
   */
  applyProfiles(panes) {
    for (const pane of panes) {
      if (pane.off || pane.status !== 'ok') continue;
      const wc = this.deck.view(pane.id)?.webContents;
      if (!wc || wc.isDestroyed() || !this.deck.onGame(wc)) continue;
      const r = this.deck.rt(pane.id);
      if (pane.state !== 'hidden') {
        const fps = this.fpsFor(pane.state) || 0;
        if (r.fps !== fps) {
          r.fps = fps;
          evalIn(wc, `window.__deckFps ? window.__deckFps.set(${fps}) : null`).catch(() => { r.fps = null; });
        }
      }
      const want = this.ultraFor(pane.state);
      if (r.ultraWanted !== want) {
        const first = r.ultraWanted === null;
        r.ultraWanted = want;
        // Ao carregar a página só liga (desligar à força apagaria a escolha de quem usa ULTRA pelo jogo).
        if (want || !first) {
          evalIn(wc, setUltraJs(want)).then((ok) => {
            if (ok !== true) r.ultraWanted = null; // tenta de novo no próximo ajuste
          }).catch(() => { r.ultraWanted = null; });
        }
      }
    }
  }

  setReduceMotion(on) {
    this.deck.store.update((c) => { c.reduceMotion = !!on; });
    for (const { wc } of this.deck.gameViews()) {
      evalIn(wc, `window.__deckMotion ? window.__deckMotion.set(${!!on}) : null`).catch(() => { });
    }
    this.deck.refresh();
  }

  setUltra(on) {
    this.deck.store.update((c) => { c.ultra = !!on; });
    for (const id of this.deck.runtime.keys()) this.deck.rt(id).ultraWanted = null;
    // Desligar o global desliga em todas (depois o automático religa nas escondidas, se for o caso).
    if (!on) {
      for (const { id, wc } of this.deck.gameViews()) {
        if (this.deck.onGame(wc)) evalIn(wc, setUltraJs(false)).catch(() => { });
        this.deck.rt(id).ultraWanted = false;
      }
    }
    this.deck.refresh();
  }

  setPerf(patch) {
    this.deck.store.update((c) => {
      const p = c.perf;
      for (const key of ['fpsFocus', 'fpsGrid', 'memGuardMb']) {
        if (key in patch) p[key] = Math.max(0, Math.min(key === 'memGuardMb' ? 16384 : 144, Math.trunc(Number(patch[key]) || 0)));
      }
      for (const key of ['ultraHidden', 'ultraGridOthers', 'gpu']) if (key in patch) p[key] = !!patch[key];
    });
    for (const id of this.deck.runtime.keys()) {
      const r = this.deck.rt(id);
      r.fps = null;
    }
    this.deck.refresh();
  }

  // ---------- eco ----------

  echoFrom(sourceId, raw) {
    if (!this.deck.echo || !raw || typeof raw !== 'object') return;
    const click = {
      path: String(raw.path || '').slice(0, 2000),
      tag: String(raw.tag || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40),
      text: String(raw.text || '').slice(0, 80),
      fx: Math.min(1, Math.max(0, Number(raw.fx) || 0.5)),
      fy: Math.min(1, Math.max(0, Number(raw.fy) || 0.5)),
    };
    if (!click.path || !click.tag) return;
    const code = replayJs(click);
    const label = click.text ? `"${click.text}"` : 'esse botão';
    for (const { id, wc } of this.deck.gameViews()) {
      if (id === sourceId) continue;
      evalIn(wc, code).then((ok) => {
        if (ok !== true) this.deck.note(id, `eco: ${label} não está nesta tela`);
      }).catch(() => { });
    }
  }

  // ---------- recompra ----------

  async pushRestock(id) {
    const wc = this.deck.view(id)?.webContents;
    const account = this.deck.store.account(id);
    if (!wc || !account || !this.deck.onGame(wc)) return;
    this.lastPush.set(id, Date.now());
    const json = JSON.stringify(account.restock);
    await evalIn(wc, `window.__deckRecompra ? window.__deckRecompra.configure(${json}) : false`).catch(() => { });
  }

  /** O relatório de 1 s da página chegou. */
  onReport(id, report) {
    if (report?.restock && report.restock.configured === false && Date.now() - (this.lastPush.get(id) || 0) > 5000) {
      this.pushRestock(id);
    }
    const win = this.restockWindows.get(id);
    if (win && !win.isDestroyed()) win.webContents.send('ev:restock-status', report?.restock || null);
  }

  openRestock(id) {
    const existing = this.restockWindows.get(id);
    if (existing && !existing.isDestroyed()) return existing.focus();
    const account = this.deck.store.account(id);
    if (!account) return;
    const win = this.deck.modules.windows.open(`restock.html`, { id }, {
      title: `Recompra · ${account.name}`, width: 600, height: 780, minWidth: 520, minHeight: 400,
    });
    this.restockWindows.set(id, win);
    win.on('closed', () => this.restockWindows.delete(id));
  }

  restockInfo(id) {
    const account = this.deck.store.account(id);
    if (!account) return null;
    return { name: account.name, config: account.restock, status: this.deck.runtime.get(id)?.report?.restock || null };
  }

  async setRestock(id, config) {
    const normalized = normalizeRestock(config);
    this.deck.store.update((c) => {
      const a = c.accounts.find((x) => x.id === id);
      if (a) a.restock = normalized;
    });
    this.deck.refresh();
    await this.pushRestock(id);
    return normalized;
  }
}

module.exports = { Automation, SCRIPTS, evalIn, withTimeout, setUltraJs };
