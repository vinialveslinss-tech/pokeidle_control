'use strict';
// A extensão "/hunt for PokeIdle" (mostra, acima do pokémon em campo, onde caçar). Ela é só scripts e CSS
// na página do jogo, então o deck faz o papel do navegador: baixa a versão publicada na loja do Firefox,
// guarda na pasta de dados e injeta nas contas. O código dela não vem com o deck; quem liga é que instala.
// Mesmo comportamento do original (pokeidleDeck, src-tauri/src/hunt.rs).

const fs = require('fs');
const path = require('path');
const { readZip } = require('./zip');

const ADDON_API = 'https://addons.mozilla.org/api/v5/addons/addon/hunt-for-pokeidle/';
const WISHLIST_URLS = ['https://pokeidleguide.io/api/wishlist', 'https://pokeidle-gg.pages.dev/api/wishlist'];

const compareVersions = (a, b) => {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
};

async function fetchJson(url, ms = 15000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

class Hunt {
  constructor(deck) {
    this.deck = deck;
    this.root = path.join(deck.dataDir, 'extensions', 'hunt-for-pokeidle');
    this.bundle = null; // { version, scripts }
  }

  load() {
    let best = null;
    try {
      for (const entry of fs.readdirSync(this.root)) {
        try {
          const b = this.readBundle(path.join(this.root, entry));
          if (!best || compareVersions(b.version, best.version) > 0) best = b;
        } catch { }
      }
    } catch { }
    this.bundle = best;
  }

  readBundle(dir) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (!String(manifest.name || '').toLowerCase().includes('hunt')) throw new Error(`não é a /hunt: ${manifest.name}`);
    const readFile = (file) => {
      const full = path.resolve(dir, file);
      if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error(`caminho inválido: ${file}`);
      return fs.readFileSync(full, 'utf8');
    };
    const scripts = [];
    for (const entry of manifest.content_scripts || []) {
      if (!(entry.matches || []).some((m) => m.includes('pokeidle.io'))) continue;
      for (const file of entry.css || []) {
        const css = JSON.stringify(readFile(file));
        // O script de início roda antes de existir o <html>: espera ele aparecer.
        scripts.push(`(() => { if (window.top !== window) return; const s = document.createElement('style');
          s.dataset.deck = 'hunt'; s.textContent = ${css};
          const add = () => (document.head || document.documentElement).appendChild(s);
          if (document.documentElement) return add();
          new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); add(); } }).observe(document, { childList: true }); })();`);
      }
      // O que roda no mundo isolado é a ponte da lista, que o deck substitui (hunt-bridge.js).
      if (entry.world === 'MAIN') {
        for (const file of entry.js || []) {
          scripts.push(`if (window.top === window) { try {\n${readFile(file)}\n} catch (e) { (window.__huntErros ||= []).push(${JSON.stringify(file)} + ': ' + (e && e.stack || e)); console.error('[deck] /hunt', e); } }`);
        }
      }
    }
    if (!scripts.length) throw new Error('a extensão não tem scripts para o jogo');
    return { version: String(manifest.version), scripts };
  }

  scripts() {
    return this.deck.config.hunt && this.bundle ? this.bundle.scripts : [];
  }

  async install() {
    const info = await fetchJson(ADDON_API);
    const version = info?.current_version?.version;
    const url = info?.current_version?.file?.url;
    if (!version || !url) throw new Error('a loja não disse a versão');
    if (!String(url).startsWith('https://addons.mozilla.org/')) throw new Error(`endereço inesperado: ${url}`);
    if (this.bundle && compareVersions(this.bundle.version, version) >= 0) return this.bundle.version;
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`download: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) throw new Error('arquivo grande demais');
    const files = readZip(buf);
    const staging = path.join(this.root, `.${version}-baixando`);
    const target = path.join(this.root, version);
    fs.rmSync(staging, { recursive: true, force: true });
    for (const [name, data] of files) {
      const out = path.join(staging, name);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
    }
    const bundle = this.readBundle(staging);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staging, target);
    for (const old of fs.readdirSync(this.root)) {
      if (old !== version) fs.rmSync(path.join(this.root, old), { recursive: true, force: true });
    }
    this.bundle = bundle;
    return version;
  }

  async set(on) {
    if (on) await this.install();
    this.deck.store.update((c) => { c.hunt = !!on; });
    this.deck.respawnAll();
  }

  /** No início, com a /hunt ligada: baixa a versão nova se saiu uma (vale a partir da próxima abertura). */
  updateLater() {
    if (!this.deck.config.hunt) return;
    this.install().catch((err) => console.error('[hunt] não conferiu a versão nova:', err.message));
  }

  async wishlist() {
    let last = null;
    for (const url of WISHLIST_URLS) {
      try {
        return await fetchJson(url, 10000);
      } catch (err) {
        last = err;
      }
    }
    throw last || new Error('sem resposta');
  }
}

module.exports = { Hunt, compareVersions };
