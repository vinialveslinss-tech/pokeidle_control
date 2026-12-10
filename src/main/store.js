'use strict';
// A configuração do deck (deck.json): contas, layout, recompra e o perfil de economia.
// Lida e gravada inteira; gravação atômica (arquivo temporário + rename).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ACCOUNTS = 4;
const MAX_STOCK = 10_000_000;
const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
const ULTRA_BALL = 4;
const ULTIMATE_POTION = 204;

const defaultRestock = () => ({
  on: false,
  balls: { on: true, id: ULTRA_BALL, keep: 30_000, below: 5_000 },
  revives: { on: true, id: 0, keep: 500, below: 100 },
  potions: { on: true, id: ULTIMATE_POTION, keep: 5_000, below: 2_000 },
  potionFirst: true,
  goldFloor: 1_000_000,
});

/** O perfil de economia: o que cada conta gasta conforme está em destaque, na grade ou escondida. */
const defaultPerf = () => ({
  fpsFocus: 30, // conta ampliada (ou sozinha no deck)
  fpsGrid: 12, // contas visíveis na grade/colunas
  ultraHidden: true, // ULTRA automático nas contas escondidas (modo ampliada, janela minimizada)
  ultraGridOthers: false, // ULTRA também nas contas da grade que não estão selecionadas
  gpu: true, // aceleração por GPU (desligar troca RAM da GPU por CPU; vale ao reiniciar)
  memGuardMb: 0, // 0 = desligado; acima disso a conta recarrega sozinha (vazamento de memória)
});

/** Acesso de IA (MCP/API local). access: id da conta → 'nenhum' | 'ler' | 'atalhos' | 'total' (padrão total). */
const defaultControl = () => ({
  enabled: true,
  port: 47615,
  token: '',
  paused: false,
  access: {},
});

/**
 * O piloto automático (o app sozinho, sem IA): por faixa de nível do treinador, a área de caça e o estoque
 * mínimo; mais a regra de caixa, o passe diário, a evolução com pedra e a automação do jogo ligada.
 * O padrão segue o leveling-plan.md (rota Água / Squirtle).
 */
const defaultPlan = () => ({
  faixas: [
    { nivel: 1, area: 'Geodude', pocoes: 0, revives: 0 },
    { nivel: 10, area: 'Diglett', pocoes: 0, revives: 0 },
    { nivel: 20, area: 'Charmander', pocoes: 500, revives: 20 },
    { nivel: 30, area: 'Rhyhorn', pocoes: 1000, revives: 25 },
    { nivel: 40, area: 'Graveler', pocoes: 2000, revives: 25 },
    { nivel: 60, area: 'Onix', pocoes: 2000, revives: 25 },
    { nivel: 80, area: 'Golem', pocoes: 5000, revives: 35 },
    { nivel: 100, area: 'Rhydon', pocoes: 7000, revives: 40, ouroMinimo: 300_000, recuo: 'Onix' },
    { nivel: 150, area: 'Outland 1', pocoes: 10_000, revives: 40 },
  ],
  pocao: 'Small Potion',
  revive: 'Revive',
  hpLimiar: 60,
  ajustarAutomacao: true,
  trocarArea: true,
  comprar: true,
  evoluir: true,
  passe: true,
});

const defaultPilot = () => ({
  on: {}, // id da conta → true
  intervalMin: 2,
  plan: defaultPlan(),
});

function normalizePlan(p) {
  const d = defaultPlan();
  p = p && typeof p === 'object' ? p : {};
  const out = pick(p, d);
  const rows = Array.isArray(p.faixas) ? p.faixas : d.faixas;
  out.faixas = rows
    .filter((f) => f && typeof f === 'object' && String(f.area || '').trim())
    .slice(0, 40)
    .map((f) => {
      const row = { nivel: int(f.nivel, 1, 100_000), area: String(f.area).trim().slice(0, 60), pocoes: int(f.pocoes, 0, MAX_STOCK), revives: int(f.revives, 0, MAX_STOCK) };
      if (Number(f.ouroMinimo) > 0 && String(f.recuo || '').trim()) {
        row.ouroMinimo = int(f.ouroMinimo, 0, 1e12);
        row.recuo = String(f.recuo).trim().slice(0, 60);
      }
      return row;
    })
    .sort((a, b) => a.nivel - b.nivel);
  if (!out.faixas.length) out.faixas = d.faixas;
  out.pocao = String(out.pocao || d.pocao).slice(0, 60);
  out.revive = String(out.revive || d.revive).slice(0, 60);
  out.hpLimiar = Math.round(int(out.hpLimiar, 10, 100) / 10) * 10;
  for (const k of ['ajustarAutomacao', 'trocarArea', 'comprar', 'evoluir', 'passe']) out[k] = !!out[k];
  return out;
}

function normalizePilot(p) {
  p = p && typeof p === 'object' ? p : {};
  const on = {};
  if (p.on && typeof p.on === 'object') for (const [id, v] of Object.entries(p.on)) if (v === true) on[id] = true;
  return { on, intervalMin: int(p.intervalMin ?? 2, 1, 60), plan: normalizePlan(p.plan) };
}

/**
 * O Gerente IA embutido: uma IA de qualquer provedor que o app chama de tempos em tempos para cuidar das contas
 * com as mesmas ferramentas do MCP. key fica cifrada pelo Windows (safeStorage, prefixo "enc:").
 */
const defaultManager = () => ({
  on: false,
  preset: 'anthropic',
  provider: 'anthropic', // 'anthropic' (SDK oficial) | 'openai' (qualquer API compatível com OpenAI)
  baseUrl: '',
  model: 'claude-opus-5-5',
  key: '',
  effort: 'low',
  intervalMin: 60,
  maxSteps: 12,
  instructions: '',
});

function normalizeManager(m) {
  const d = defaultManager();
  m = pick(m && typeof m === 'object' ? m : {}, d);
  m.on = !!m.on;
  m.preset = String(m.preset || d.preset).replace(/[^a-z0-9-]/gi, '').slice(0, 30) || d.preset;
  m.provider = m.provider === 'openai' ? 'openai' : 'anthropic';
  m.baseUrl = /^https?:\/\/\S+$/i.test(String(m.baseUrl || '').trim()) ? String(m.baseUrl).trim().slice(0, 300) : '';
  m.model = String(m.model || '').trim().slice(0, 120) || (m.provider === 'anthropic' ? d.model : '');
  m.key = typeof m.key === 'string' ? m.key.slice(0, 4000) : '';
  m.effort = ['', 'low', 'medium', 'high'].includes(m.effort) ? m.effort : d.effort;
  m.intervalMin = int(m.intervalMin, 5, 1440);
  m.maxSteps = int(m.maxSteps, 1, 40);
  m.instructions = String(m.instructions || '').slice(0, 4000);
  return m;
}

const defaults = () => ({
  accounts: [],
  removed: [],
  pendingDelete: [],
  layout: 'grid', // 'grid' | 'columns' | 'focus'
  layoutBeforeFocus: 'grid',
  focused: null,
  selected: null, // a conta "ativa" na grade (recebe o FPS de destaque)
  stacked: false,
  zoom: 1.0,
  zoomOutsideFocus: null,
  window: null,
  maximized: false,
  ultra: false, // ULTRA em todas as contas (como no original)
  reduceMotion: true,
  hunt: false,
  perf: defaultPerf(),
  control: defaultControl(),
  pilot: defaultPilot(),
  manager: defaultManager(),
});

/** Só as chaves conhecidas; o que sobrou de versões antigas (ex.: lives) some na próxima gravação. */
function pick(raw, base) {
  const out = {};
  for (const k of Object.keys(base)) out[k] = raw[k] === undefined ? base[k] : raw[k];
  return out;
}

const int = (v, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(v) || 0)));

function normalizeRule(r, fallback) {
  r = r && typeof r === 'object' ? r : {};
  return {
    on: r.on === undefined ? fallback.on : !!r.on,
    id: Math.max(0, Math.trunc(Number(r.id ?? fallback.id) || 0)),
    keep: int(r.keep ?? fallback.keep, 0, MAX_STOCK),
    below: int(r.below ?? fallback.below, 0, MAX_STOCK),
  };
}

function normalizeRestock(c) {
  const d = defaultRestock();
  c = c && typeof c === 'object' ? c : {};
  return {
    on: !!c.on,
    balls: normalizeRule(c.balls, d.balls),
    revives: normalizeRule(c.revives, d.revives),
    potions: normalizeRule(c.potions, d.potions),
    potionFirst: c.potionFirst === undefined ? d.potionFirst : !!c.potionFirst,
    goldFloor: Math.max(0, Math.trunc(Number(c.goldFloor ?? d.goldFloor) || 0)),
  };
}

function normalizeAccount(a) {
  return {
    id: typeof a.id === 'string' && /^[0-9a-f-]{36}$/i.test(a.id) ? a.id : crypto.randomUUID(),
    name: String(a.name || 'Conta').slice(0, 40),
    off: !!a.off,
    muted: !!a.muted,
    restock: normalizeRestock(a.restock),
  };
}

function closestZoom(z) {
  return ZOOM_LEVELS.reduce((best, l) => (Math.abs(l - z) < Math.abs(best - z) ? l : best), 1.0);
}

class Store {
  constructor(file) {
    this.file = file;
    this.config = Store.load(file);
    this.save();
  }

  static load(file) {
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { }
    return Store.normalize(raw);
  }

  static normalize(raw) {
    const d = defaults();
    const c = pick(raw && typeof raw === 'object' ? raw : {}, d);
    c.accounts = (Array.isArray(c.accounts) ? c.accounts : []).slice(0, MAX_ACCOUNTS).map(normalizeAccount);
    c.removed = (Array.isArray(c.removed) ? c.removed : []).map(normalizeAccount);
    c.pendingDelete = (Array.isArray(c.pendingDelete) ? c.pendingDelete : []).filter((x) => typeof x === 'string');
    if (!['grid', 'columns', 'focus'].includes(c.layout)) c.layout = 'grid';
    if (!['grid', 'columns'].includes(c.layoutBeforeFocus)) c.layoutBeforeFocus = 'grid';
    c.zoom = closestZoom(Number(c.zoom) || 1);
    c.perf = pick(c.perf && typeof c.perf === 'object' ? c.perf : {}, defaultPerf());
    c.perf.fpsFocus = int(c.perf.fpsFocus, 0, 144);
    c.perf.fpsGrid = int(c.perf.fpsGrid, 0, 144);
    c.perf.memGuardMb = int(c.perf.memGuardMb, 0, 16384);
    c.control = pick(c.control && typeof c.control === 'object' ? c.control : {}, defaultControl());
    c.control.enabled = c.control.enabled !== false;
    c.control.paused = !!c.control.paused;
    c.control.port = int(c.control.port, 1024, 65535);
    if (typeof c.control.token !== 'string' || c.control.token.length < 24) c.control.token = crypto.randomBytes(24).toString('base64url');
    c.control.access = c.control.access && typeof c.control.access === 'object' ? c.control.access : {};
    c.pilot = normalizePilot(c.pilot);
    c.manager = normalizeManager(c.manager);
    if (c.accounts.length === 0) c.accounts.push(Store.newAccount(c));
    Store.fixFocus(c);
    if (c.selected && !c.accounts.some((a) => a.id === c.selected)) c.selected = null;
    return c;
  }

  static newAccount(c) {
    const taken = (name) => [...c.accounts, ...c.removed].some((a) => a.name === name);
    let n = 1;
    while (taken(`Conta ${n}`)) n++;
    return normalizeAccount({ id: crypto.randomUUID(), name: `Conta ${n}` });
  }

  static fixFocus(c) {
    const exists = c.focused && c.accounts.some((a) => a.id === c.focused);
    if (!exists) {
      c.focused = null;
      if (c.layout === 'focus') Store.leaveFocus(c);
    }
  }

  static leaveFocus(c) {
    c.layout = c.layoutBeforeFocus === 'focus' ? 'grid' : c.layoutBeforeFocus;
    if (c.zoomOutsideFocus != null) {
      c.zoom = c.zoomOutsideFocus;
      c.zoomOutsideFocus = null;
    }
  }

  static focus(c, id) {
    if (c.layout !== 'focus') {
      c.layoutBeforeFocus = c.layout;
      c.zoomOutsideFocus = c.zoom;
      c.zoom = 1.0;
    }
    c.layout = 'focus';
    c.focused = id;
  }

  static setLayout(c, layout) {
    if (layout === 'focus') {
      const id = c.focused || c.selected || c.accounts[0]?.id;
      if (id) Store.focus(c, id);
    } else if (c.layout === 'focus') {
      c.layoutBeforeFocus = layout;
      Store.leaveFocus(c);
    } else {
      c.layout = layout;
      c.layoutBeforeFocus = layout;
    }
  }

  static toggleFocus(c, id) {
    if (c.layout === 'focus' && c.focused === id) Store.leaveFocus(c);
    else Store.focus(c, id);
  }

  static stepZoom(c, dir) {
    const z = c.zoom;
    c.zoom = dir < 0
      ? [...ZOOM_LEVELS].reverse().find((l) => l < z - 0.001) ?? ZOOM_LEVELS[0]
      : ZOOM_LEVELS.find((l) => l > z + 0.001) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  }

  read(fn) {
    return fn(this.config);
  }

  update(fn) {
    const result = fn(this.config);
    this.save();
    return result;
  }

  account(id) {
    return this.config.accounts.find((a) => a.id === id) || null;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[deck] não salvou', this.file, err.message);
    }
  }
}

module.exports = {
  Store, MAX_ACCOUNTS, MAX_STOCK, ZOOM_LEVELS, ULTRA_BALL, ULTIMATE_POTION,
  defaultRestock, defaultPerf, defaultControl, defaultPilot, defaultPlan, normalizePlan, normalizePilot, defaultManager, normalizeManager, normalizeRestock, closestZoom,
};
