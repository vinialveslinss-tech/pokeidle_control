'use strict';
// O catálogo do jogo que os atalhos precisam (nomes e preços dos itens, a linha de evolução das espécies),
// baixado uma vez dos mesmos arquivos públicos que o jogo usa e guardado só no essencial, para as 4 contas.

const { net } = require('electron');

const ORIGIN = 'https://pokeidle.io';
const TTL = 6 * 3600_000;
const RETRY = 60_000;

let cache = null;
let loading = null;
let failedAt = 0;

async function getJson(path) {
  const r = await net.fetch(ORIGIN + path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

async function load() {
  const [items, creatures, extra] = await Promise.all([
    getJson('/assets/items.json'),
    getJson('/assets/creatures.json'),
    getJson('/assets/creatures-novos.json').catch(() => null),
  ]);
  const itens = new Map();
  for (const i of items.items ?? []) {
    if (!i || typeof i.id !== 'number') continue;
    itens.set(i.id, {
      id: i.id, nome: String(i.name ?? i.id), categoria: i.category ?? null, preco: Number(i.npcPrice) || 0,
      curaPct: Number(i.healPct) || 0, cura: Number(i.healAmount) || 0, revivePct: Number(i.revivePct) || 0,
    });
  }
  const especies = new Map();
  for (const c of [...(creatures.creatures ?? []), ...(extra?.creatures ?? [])]) {
    if (!c || typeof c.pokeId !== 'number' || especies.has(c.pokeId)) continue;
    especies.set(c.pokeId, { id: c.pokeId, nome: c.name, tipo: c.type1 ?? null, tipo2: c.type2 ?? null, evoluiPara: c.evolvesToId || 0, evoluiNivel: c.evolveLevel || 0 });
  }
  return { itens, especies, at: Date.now() };
}

/** O catálogo (baixa na primeira vez e a cada 6 h). Falhou: tenta de novo depois de 1 min. */
async function catalog() {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (loading) return loading;
  if (!cache && Date.now() - failedAt < RETRY) throw new Error('não consegui baixar o catálogo do jogo agora; tente de novo em 1 minuto');
  loading = load()
    .then((c) => (cache = c))
    .catch((err) => {
      failedAt = Date.now();
      if (cache) return cache;
      throw new Error(`não consegui baixar o catálogo do jogo (${err.message})`);
    })
    .finally(() => { loading = null; });
  return loading;
}

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

/** Item pelo id ou pelo nome ("Ultra Potion", "revive"). */
function findItem(cat, ref, filter = () => true) {
  const n = Number(ref);
  if (Number.isInteger(n) && cat.itens.has(n)) {
    const it = cat.itens.get(n);
    return filter(it) ? it : null;
  }
  const want = norm(ref);
  if (!want) return null;
  const list = [...cat.itens.values()].filter(filter);
  return list.find((i) => norm(i.nome) === want) ?? list.find((i) => norm(i.nome).includes(want)) ?? null;
}

/** Para os testes: um catálogo pronto, sem baixar. */
function prime(c) {
  cache = c ? { ...c, at: Date.now() } : null;
}

module.exports = { catalog, findItem, norm, prime };
