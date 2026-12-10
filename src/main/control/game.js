'use strict';
// Atalhos do jogo: em vez de clicar pela tela, mandam o mesmo pedido que o botão do jogo manda, pelo socket da
// própria conta, e esperam a resposta do jogo (sucesso, recusa ou nada). As mesmas funções servem às IAs (como
// ferramentas) e ao piloto automático. Nunca usam "Desistir do Combate" (perde 10% do XP).

const { catalog, findItem, norm } = require('./catalog');

const CONTA = { type: 'string', description: 'A conta: número no deck (1 a 4), nome (ex.: "Conta 2") ou id.' };
const ESCAPE_ROPE = 70010;
const MAX_QTY = 9999;

// O que enviar_jogo nunca manda: gastar diamantes, vender/soltar/descartar, mercado de jogadores, conta e senha,
// e o "Desistir do Combate".
const BLOCKED = /desistir|vend|sell|descart|solt|exclu|apag|delet|leil|market\.|anunc|comprarvip|diamant|desbloque|conta\.|auth\.|senha|tfa|saque|transfer|doar|presente|guild\.sair|trade|troca\.(propor|aceitar)/i;

const fmt = (n) => (typeof n === 'number' ? Math.round(n).toLocaleString('pt-BR') : String(n));

async function state(ctl, acc) {
  const s = await ctl.page(acc.id, 'game');
  if (!s?.carregado) throw new Error(`a ${acc.name} ainda não recebeu o estado do jogo (está na tela de login ou carregando)`);
  if (!s.conectado) throw new Error(`a ${acc.name} está sem conexão com o jogo agora`);
  return s;
}

/** A resposta do jogo em texto curto. */
function answer(r, okText) {
  if (r?.ok === true) return okText(r.evento || {});
  if (r?.ok === false) {
    const p = r.params && Object.keys(r.params).length ? ` ${JSON.stringify(r.params)}` : '';
    throw new Error(`o jogo recusou: ${r.recusa || 'sem motivo'}${p}`);
  }
  return null;
}

// ---------- ações ----------

async function hunts(ctl, acc, a = {}) {
  const s = await state(ctl, acc);
  const list = await ctl.page(acc.id, 'hunts');
  const want = a.busca ? norm(a.busca) : '';
  let rows = list
    .map((h) => ({ ...h, liberada: (s.nivel ?? 0) >= (h.nivel ?? 0), atual: s.area?.slug === h.slug }))
    .filter((h) => !want || norm(h.nome).includes(want) || norm(h.slug).includes(want) || (h.especies || []).some((e) => norm(e).includes(want)));
  rows.sort((x, y) => (x.nivel ?? 0) - (y.nivel ?? 0));
  if (!want && !a.todas) {
    // Perto do nível: as 25 mais altas já liberadas e as 5 próximas.
    const open = rows.filter((h) => h.liberada).slice(-25);
    const next = rows.filter((h) => !h.liberada).slice(0, 5);
    rows = [...open, ...next];
  }
  return {
    nivelDoTreinador: s.nivel,
    areaAtual: s.area,
    areas: rows.slice(0, 120).map((h) => ({ slug: h.slug, nome: h.nome, nivel: h.nivel, regiao: h.regiao || h.area || null, liberada: h.liberada, atual: h.atual || undefined, especies: h.especies })),
  };
}

const isOutland = (h) => h.area === 'outland' || h.regiao === 'outland';
// Os tiers da Outland (shared/outland-tiers.mjs do jogo): o id é 100 + número; o nível do treinador libera cada um.
const OUTLAND_BASE = 100;
const OUTLAND_LEVELS = [150, 500, 750, 1000, 1250, 1500, 1800, 2000, 2250, 2500, 3000, 3250, 3500, 4000, 5000, 6000, 7000, 8000, 10000, 11000,
  12000, 14000, 15000, 17000, 19000, 21000, 24000, 28000, 32000, 36000, 38000, 40000, 41000, 43000, 45000, 48000, 52000, 58000, 60000, 65000];
const currentTier = (s) => {
  const t = Number(s.outlandTier);
  if (!t) return OUTLAND_BASE + 1;
  return t > OUTLAND_BASE ? t : OUTLAND_BASE + 1 + OUTLAND_LEVELS.filter((l) => l <= ({ 1: 150, 2: 1000, 3: 2000, 4: 4000, 5: 8000, 6: 16000, 7: 24000, 8: 36000 }[t] ?? 150)).length - 1;
};

/**
 * Acha a área pelo slug ou nome (ou pela espécie, se só uma área tem). "Outland" / "Outland 3": a primeira área
 * da Outland, e o número é o tier (Outland 1, 2…) que o jogo escolhe à parte.
 */
function pickHunt(list, ref) {
  const want = norm(ref);
  if (!want) throw new Error('diga a área (slug ou nome); veja areas_de_caca');
  const out = /^outland(?:\s*(?:tier\s*)?(\d+))?$/.exec(want);
  if (out && !list.some((h) => norm(h.nome) === want || norm(h.slug) === want)) {
    const hit = list.filter(isOutland).sort((a, b) => (a.nivel ?? 0) - (b.nivel ?? 0))[0];
    if (!hit) throw new Error('não achei áreas da Outland nesta conta');
    const n = out[1] ? Number(out[1]) : null;
    if (n !== null && !(n >= 1 && n <= OUTLAND_LEVELS.length)) throw new Error(`a Outland vai de 1 a ${OUTLAND_LEVELS.length}`);
    return { ...hit, tier: n === null ? null : OUTLAND_BASE + n, tierNome: n === null ? null : `Outland ${n}`, tierNivel: n === null ? null : OUTLAND_LEVELS[n - 1] };
  }
  let hits = list.filter((h) => norm(h.slug) === want || norm(h.nome) === want);
  if (!hits.length) hits = list.filter((h) => norm(h.nome).includes(want) || norm(h.slug).includes(want));
  if (!hits.length) hits = list.filter((h) => (h.especies || []).some((e) => norm(e) === want));
  if (!hits.length) throw new Error(`não achei a área "${ref}"; veja areas_de_caca`);
  if (hits.length > 1) {
    const exact = hits.filter((h) => norm(h.nome) === want);
    if (exact.length === 1) return exact[0];
    throw new Error(`"${ref}" bate com ${hits.length} áreas: ${hits.slice(0, 10).map((h) => `${h.nome} [${h.slug}, nv ${h.nivel}]`).join('; ')}. Use o slug.`);
  }
  return hits[0];
}

async function changeArea(ctl, acc, a) {
  const s = await state(ctl, acc);
  const hunt = pickHunt(await ctl.page(acc.id, 'hunts'), a.area);
  if ((s.nivel ?? 0) < (hunt.nivel ?? 0)) throw new Error(`${hunt.nome} pede nível ${hunt.nivel}; a ${acc.name} está no ${s.nivel}`);
  if (hunt.tier && (s.nivel ?? 0) < hunt.tierNivel) throw new Error(`${hunt.tierNome} pede nível ${hunt.tierNivel}; a ${acc.name} está no ${s.nivel}`);
  const tierOk = !hunt.tier || currentTier(s) === hunt.tier;
  if (s.area?.slug === hunt.slug && s.local === 'caca' && tierOk) return `a ${acc.name} já está caçando em ${hunt.nome}`;
  if (s.area?.slug === hunt.slug && s.local === 'caca') return setTier(ctl, acc, hunt);
  if (s.local === 'arena' || s.local === 'mistico') throw new Error(`a ${acc.name} está numa luta de ${s.local === 'arena' ? 'chefe' : 'místico'}; espere acabar`);
  if (s.local === 'torre' && !a.sairDaTorre) throw new Error(`a ${acc.name} está na Torre; para sair e trocar de área, mande sairDaTorre: true`);
  if (s.trocaDeAreaLiberaEmSeg > 0) throw new Error(`a troca de área está em espera: libera em ${s.trocaDeAreaLiberaEmSeg} s`);
  if (s.local === 'caca' || s.local === 'safari') {
    const left = await ctl.page(acc.id, 'waitCombatFree', [a.esperarCombate ?? 20], 130_000);
    if (left > 0) throw new Error(`a ${acc.name} está em combate (trava de ${left} s); tente de novo depois`);
  }
  const msg = { t: 'hunt.select', slug: hunt.slug, ...(s.local === 'torre' ? { sairDaTorre: true } : {}) };
  const r = await ctl.page(acc.id, 'command', [msg, ['hunt'], 10_000], 15_000);
  const went = answer(r, (e) => `a ${acc.name} foi para ${e.nome || hunt.nome}`)
    ?? `pedido enviado (ir para ${hunt.nome}); o jogo não confirmou em 10 s, confira com estado_jogo`;
  return tierOk ? went : `${went}; ${await setTier(ctl, acc, hunt).catch((err) => err.message)}`;
}

/** O tier da Outland (o id do jogo: 101 = Outland 1). */
async function setTier(ctl, acc, hunt) {
  const r = await ctl.page(acc.id, 'command', [{ t: 'outland.tier', tier: hunt.tier }, ['outlandTier'], 8000], 12_000);
  return answer(r, (e) => `${e.nome || hunt.tierNome} escolhida`) ?? `pedido de ${hunt.tierNome} enviado; o jogo não confirmou`;
}

async function goCenter(ctl, acc, a = {}) {
  const s = await state(ctl, acc);
  if (s.local === 'centro') return `a ${acc.name} já está no Centro Pokémon`;
  if (s.local === 'arena' || s.local === 'mistico' || s.local === 'torre' || s.local === 'casa') throw new Error(`a ${acc.name} está em "${s.local}", não numa caça`);
  let left = await ctl.page(acc.id, 'waitCombatFree', [a.esperarCombate ?? 30], 130_000);
  if (left > 0) {
    if (!a.usarCorda) throw new Error(`a ${acc.name} está em combate (trava de ${left} s). Tente de novo, aumente esperarCombate ou mande usarCorda: true (gasta 1 Escape Rope). Nunca use "Desistir do Combate".`);
    if (!(Number(s.itens?.[ESCAPE_ROPE]) > 0)) throw new Error(`a ${acc.name} está em combate (trava de ${left} s) e não tem Escape Rope`);
    const r = await ctl.page(acc.id, 'command', [{ t: 'item.use', itemId: ESCAPE_ROPE }, ['escapeRope', 'centro'], 10_000], 15_000);
    return answer(r, (e) => `usou Escape Rope e foi ao Centro${e.restam !== undefined ? ` (restam ${e.restam})` : ''}`)
      ?? 'Escape Rope enviada; o jogo não confirmou em 10 s';
  }
  const r = await ctl.page(acc.id, 'command', [{ t: 'centro.ir' }, ['centro'], 10_000], 15_000);
  return answer(r, () => `a ${acc.name} foi ao Centro Pokémon (saída segura, sem perder XP)`)
    ?? 'pedido enviado; o jogo não confirmou em 10 s, confira com estado_jogo';
}

async function heal(ctl, acc) {
  const s = await state(ctl, acc);
  if (s.local !== 'centro') throw new Error(`a ${acc.name} não está no Centro Pokémon (está em "${s.local}"); use ir_centro antes`);
  const r = await ctl.page(acc.id, 'command', [{ t: 'centro.curar' }, ['curado', 'joy'], 8000], 12_000);
  return answer(r, (e) => (e.k === 'joy' && e.fala === 'jaCurado' ? 'o time já estava curado' : 'time curado'))
    ?? 'pedido enviado; o jogo não confirmou em 8 s';
}

async function buy(ctl, acc, a) {
  const s = await state(ctl, acc);
  const qty = Math.trunc(Number(a.quantidade));
  if (!(qty >= 1 && qty <= MAX_QTY)) throw new Error(`quantidade de 1 a ${MAX_QTY}`);
  const balls = await ctl.page(acc.id, 'bolas');
  const want = norm(a.item);
  const cat = await catalog();
  // Pelo nome; número é id de item (as pokébolas têm ids 1–5, que só valem se não houver item com esse id).
  let ball = balls.find((b) => norm(b.nome) === want) || (/ball|bola/.test(want) ? balls.find((b) => norm(b.nome).includes(want)) : null);
  if (!ball && /^\d+$/.test(String(a.item).trim()) && !cat.itens.has(Number(a.item))) ball = balls.find((b) => b.id === Number(a.item));
  let kind; let item;
  if (ball) {
    if (!ball.compravel) throw new Error(`${ball.nome} não é vendida no Market do NPC`);
    kind = 'ball';
    item = { id: ball.id, nome: ball.nome, preco: ball.preco };
  } else {
    const found = findItem(cat, a.item, (i) => i.preco > 0 && (i.categoria === 'heal' || i.categoria === 'revive'));
    if (!found) {
      const any = findItem(cat, a.item);
      if (any) throw new Error(`${any.nome} não é vendido no Market do NPC (o NPC só vende pokébolas, poções e revives)`);
      throw new Error(`não achei "${a.item}"; à venda: ${balls.filter((b) => b.compravel).map((b) => b.nome).join(', ')}, e poções/revives (ex.: "Small Potion", "Ultra Potion", "Revive")`);
    }
    kind = 'item';
    item = found;
  }
  const cost = (item.preco || 0) * qty;
  if (cost > 0 && typeof s.ouro === 'number' && cost > s.ouro) throw new Error(`${qty}× ${item.nome} custa ${fmt(cost)} e a ${acc.name} tem ${fmt(s.ouro)} de ouro`);
  const r = await ctl.page(acc.id, 'command', [{ t: 'shop.buy', kind, id: item.id, qty }, ['compra'], 10_000], 15_000);
  return answer(r, (e) => `comprou ${fmt(e.qtd ?? qty)}× ${e.nome || item.nome}${e.gasto ? ` por ${fmt(e.gasto)} de ouro` : ''}`)
    ?? 'pedido de compra enviado; o jogo não confirmou em 10 s, confira o estoque com estado_jogo';
}

async function evolve(ctl, acc, a = {}) {
  const s = await state(ctl, acc);
  const cat = await catalog();
  const all = await ctl.page(acc.id, 'pokemons');
  let pk;
  if (a.pokemon === undefined || a.pokemon === null || a.pokemon === '') pk = all.find((p) => p.id === s.ativoId);
  else {
    const want = norm(a.pokemon);
    pk = all.find((p) => String(p.id) === String(a.pokemon));
    if (!pk) {
      const hits = all.filter((p) => norm(p.nome) === want);
      const team = hits.filter((p) => p.slot !== null && p.slot !== undefined);
      if (team.length === 1 || hits.length === 1) pk = team[0] || hits[0];
      else if (hits.length > 1) throw new Error(`há ${hits.length} pokémons "${a.pokemon}"; use o id (estado_jogo mostra o time com ids)`);
    }
  }
  if (!pk) throw new Error(`não achei o pokémon "${a.pokemon ?? 'ativo'}" na ${acc.name}`);
  const sp = cat.especies.get(pk.speciesId);
  let target = null;
  if (a.destino !== undefined && a.destino !== null && a.destino !== '') {
    const n = Number(a.destino);
    target = Number.isInteger(n) ? cat.especies.get(n) : [...cat.especies.values()].find((e) => norm(e.nome) === norm(a.destino));
    if (!target) throw new Error(`não achei a espécie "${a.destino}"`);
  } else if (sp?.evoluiPara) target = cat.especies.get(sp.evoluiPara);
  if (!target) throw new Error(`${pk.nome} não tem evolução conhecida (ou é da Outland, que não evolui)`);
  if (!a.forcar) {
    if (sp?.evoluiNivel && (pk.level ?? 0) < sp.evoluiNivel) throw new Error(`${pk.nome} está no nível ${pk.level}; evolui no ${sp.evoluiNivel}`);
    const stone = s.pedrasEvolucao?.[sp?.tipo] ?? s.pedrasEvolucao?.NORMAL ?? null;
    if (stone?.itemId && !pk.shiny && !(Number(s.itens?.[stone.itemId]) >= 1)) {
      throw new Error(`falta 1 ${stone.nome || cat.itens.get(stone.itemId)?.nome || 'pedra'} na mochila para evoluir ${pk.nome} (o NPC não vende pedras: vêm de loot ou do mercado de jogadores)`);
    }
  }
  const r = await ctl.page(acc.id, 'command', [{ t: 'pokemon.evoluir', pokemonId: pk.id, alvoId: target.id }, ['evolucao'], 15_000], 20_000);
  return answer(r, (e) => `${e.de || pk.nome} evoluiu para ${e.nome || target.nome}`)
    ?? `pedido enviado (${pk.nome} → ${target.nome}); o jogo não confirmou em 15 s`;
}

async function claimPass(ctl, acc) {
  await state(ctl, acc);
  const r = await ctl.page(acc.id, 'command', [{ t: 'passe.resgatar' }, ['passe'], 8000], 12_000);
  if (r?.ok === false) return `nada a resgatar (${r.recusa || 'o jogo recusou'})`;
  if (r?.ok === true) {
    const p = r.evento?.params;
    const prizes = (p?.premios || []).map((x) => `${x.tipo}${x.qtd ? ` ×${fmt(x.qtd)}` : ''}`).join(', ');
    return `passe resgatado${p?.degrau ? ` (dia ${p.degrau})` : ''}${prizes ? `: ${prizes}` : ''}`;
  }
  return 'nada a resgatar hoje (ou o nível ainda não libera o passe)';
}

async function automation(ctl, acc, a) {
  await state(ctl, acc);
  const patch = {};
  const ids = async (list, filter) => {
    const cat = await catalog();
    return (Array.isArray(list) ? list : [list]).map((x) => {
      const it = findItem(cat, x, filter);
      if (!it) throw new Error(`não achei o item "${x}"`);
      return it.id;
    });
  };
  if (typeof a.usarPocoes === 'boolean') patch.autoPotion = a.usarPocoes;
  if (a.pocoes !== undefined) patch.potionIds = await ids(a.pocoes, (i) => i.categoria === 'heal');
  if (a.hpLimiar !== undefined) {
    const p = Number(a.hpLimiar);
    if (!(p >= 10 && p <= 100)) throw new Error('hpLimiar é em %: de 10 a 100');
    patch.hpLimiar = Math.round(p / 10) / 10;
  }
  if (typeof a.usarRevive === 'boolean') patch.autoRevive = a.usarRevive;
  if (a.revives !== undefined) patch.reviveIds = await ids(a.revives, (i) => i.categoria === 'revive');
  if (typeof a.voltarParaHunt === 'boolean') patch.autoVoltarHunt = a.voltarParaHunt;
  if (a.bolas !== undefined) {
    const balls = await ctl.page(acc.id, 'bolas');
    patch.ballIds = (Array.isArray(a.bolas) ? a.bolas : [a.bolas]).map((x) => {
      const b = balls.find((y) => String(y.id) === String(x) || norm(y.nome) === norm(x));
      if (!b) throw new Error(`não achei a pokébola "${x}"`);
      return b.id;
    });
  }
  if (!Object.keys(patch).length) throw new Error('diga o que mudar (usarPocoes, pocoes, hpLimiar, usarRevive, revives, voltarParaHunt, bolas)');
  const auto = await ctl.page(acc.id, 'setAuto', [patch], 8000);
  return summarizeAuto(auto);
}

function summarizeAuto(auto) {
  if (!auto) return null;
  return {
    usarPocoes: !!auto.autoPotion, pocoes: auto.potionIds ?? [], hpLimiarPct: Math.round((auto.hpLimiar ?? 0.3) * 100),
    usarRevive: !!auto.autoRevive, revives: auto.reviveIds ?? [], voltarParaHunt: !!auto.autoVoltarHunt, bolas: auto.ballIds ?? [],
  };
}

async function setActive(ctl, acc, a) {
  const s = await state(ctl, acc);
  const want = norm(a.pokemon);
  const pk = s.time.find((p) => String(p.id) === String(a.pokemon)) || s.time.find((p) => norm(p.nome) === want);
  if (!pk) throw new Error(`"${a.pokemon}" não está no time da ${acc.name}; time: ${s.time.map((p) => `${p.nome} (${p.id})`).join(', ')}`);
  if (pk.ativo) return `${pk.nome} já é o ativo`;
  const r = await ctl.page(acc.id, 'command', [{ t: 'team.active', pokemonId: pk.id }, ['troca'], 8000], 12_000);
  return answer(r, (e) => `${e.nome || pk.nome} agora é o pokémon ativo`) ?? 'pedido enviado; o jogo não confirmou em 8 s';
}

async function raw(ctl, acc, a) {
  let msg = a.mensagem;
  if (typeof msg === 'string') {
    try { msg = JSON.parse(msg); } catch { throw new Error('mensagem tem de ser um objeto JSON, ex.: {"t":"centro.ir"}'); }
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') throw new Error('mensagem precisa ser um objeto com "t" (o tipo do pedido)');
  if (BLOCKED.test(msg.t) || msg.t === 'hello' || msg.t === 'ping') throw new Error(`o pedido "${msg.t}" é bloqueado aqui (gasta diamantes, vende/descarta, mexe na conta ou perde XP)`);
  const wait = Array.isArray(a.esperarEventos) ? a.esperarEventos.map(String).slice(0, 10) : [];
  const r = await ctl.page(acc.id, 'command', [msg, wait, Math.min(20_000, Number(a.esperarMs) || 3000)], 25_000);
  if (r?.ok === false) throw new Error(`o jogo recusou: ${r.recusa || 'sem motivo'}`);
  return r?.ok ? { enviado: true, resposta: r.evento } : { enviado: true, resposta: null };
}

const actions = { state, hunts, changeArea, goCenter, heal, buy, evolve, claimPass, automation, setActive, raw, summarizeAuto };

// ---------- ferramentas ----------

const TOOLS = [
  {
    name: 'estado_jogo',
    title: 'Estado do jogo',
    level: 'ler',
    description: 'O estado da conta direto do jogo (sem abrir telas): nível e XP, ouro, diamantes, gemas, onde está (caça/centro/cidade/torre…), a área, travas (combate, troca de área), o time com HP, pokébolas e itens (id → quantidade), a automação e os últimos avisos do jogo. Sem conta: todas.',
    input: { conta: { ...CONTA, description: 'Opcional: a conta; sem ela, todas.' } },
    optionalAccount: true,
    run: async (ctl, a, acc) => {
      if (acc) return state(ctl, acc);
      const out = {};
      for (const x of ctl.allowed('ler')) {
        try { out[x.name] = await state(ctl, x); } catch (err) { out[x.name] = { erro: err.message }; }
      }
      return out;
    },
  },
  {
    name: 'areas_de_caca',
    title: 'Áreas de caça',
    level: 'ler',
    description: 'As áreas de caça (slug, nome, nível pedido, espécies) e quais a conta já liberou. Sem busca: as mais altas liberadas e as próximas. busca filtra por nome, slug ou espécie.',
    input: { conta: CONTA, busca: { type: 'string' }, todas: { type: 'boolean', description: 'Todas as áreas (lista longa).' } },
    required: ['conta'],
    run: (ctl, a, acc) => hunts(ctl, acc, a),
  },
  {
    name: 'trocar_area',
    title: 'Trocar de área',
    level: 'atalhos',
    description: 'Leva a conta para outra área de caça (pelo slug ou nome de areas_de_caca). Espera a trava de combate soltar (até esperarCombate s) e respeita a espera de troca do jogo. Funciona também do Centro.',
    input: { conta: CONTA, area: { type: 'string' }, esperarCombate: { type: 'integer', description: 'Segundos para esperar a trava de combate (padrão 20, até 120).' }, sairDaTorre: { type: 'boolean' } },
    required: ['conta', 'area'],
    run: (ctl, a, acc) => changeArea(ctl, acc, a),
  },
  {
    name: 'ir_centro',
    title: 'Ir para o Centro',
    level: 'atalhos',
    description: 'Sai da caça pelo "Ir para o Centro Pokémon" (seguro, sem perder XP), esperando a trava de combate. Nunca usa "Desistir do Combate". usarCorda: se a trava não soltar, gasta 1 Escape Rope.',
    input: { conta: CONTA, esperarCombate: { type: 'integer', description: 'Padrão 30 s, até 120.' }, usarCorda: { type: 'boolean' } },
    required: ['conta'],
    run: (ctl, a, acc) => goCenter(ctl, acc, a),
  },
  {
    name: 'curar',
    title: 'Curar o time',
    level: 'atalhos',
    description: 'Cura o time com a enfermeira (a conta precisa estar no Centro Pokémon).',
    input: { conta: CONTA },
    required: ['conta'],
    run: (ctl, a, acc) => heal(ctl, acc),
  },
  {
    name: 'comprar',
    title: 'Comprar no Market',
    level: 'atalhos',
    description: 'Compra no Market do NPC (pokébolas, poções, revives) pelo nome ou id do item. Confere o ouro antes. Ex.: item "Small Potion", quantidade 500.',
    input: { conta: CONTA, item: { type: 'string' }, quantidade: { type: 'integer', description: `1 a ${MAX_QTY}.` } },
    required: ['conta', 'item', 'quantidade'],
    run: (ctl, a, acc) => buy(ctl, acc, a),
  },
  {
    name: 'evoluir',
    title: 'Evoluir pokémon',
    level: 'atalhos',
    description: 'Evolui um pokémon (padrão: o ativo) para a próxima forma. Confere nível e a pedra na mochila (toda evolução gasta 1 pedra do tipo). destino: só para evoluções com mais de um caminho.',
    input: { conta: CONTA, pokemon: { type: 'string', description: 'Id ou nome; padrão o ativo.' }, destino: { type: 'string', description: 'Espécie de destino (nome ou id).' }, forcar: { type: 'boolean', description: 'Pula as conferências (o jogo ainda decide).' } },
    required: ['conta'],
    run: (ctl, a, acc) => evolve(ctl, acc, a),
  },
  {
    name: 'trocar_ativo',
    title: 'Trocar pokémon ativo',
    level: 'atalhos',
    description: 'Põe outro pokémon do time como ativo (pelo nome ou id).',
    input: { conta: CONTA, pokemon: { type: 'string' } },
    required: ['conta', 'pokemon'],
    run: (ctl, a, acc) => setActive(ctl, acc, a),
  },
  {
    name: 'resgatar_passe',
    title: 'Resgatar passe',
    level: 'atalhos',
    description: 'Resgata o prêmio do dia do Passe de Batalha (vira à meia-noite de Brasília). Sem conta: em todas que a IA pode mexer.',
    input: { conta: { ...CONTA, description: 'Opcional: a conta; sem ela, todas.' } },
    optionalAccount: true,
    run: async (ctl, a, acc) => {
      if (acc) return claimPass(ctl, acc);
      const out = {};
      for (const x of ctl.allowed('atalhos')) {
        try { out[x.name] = await ctl.serial(x.id, () => claimPass(ctl, x)); } catch (err) { out[x.name] = `erro: ${err.message}`; }
      }
      return out;
    },
  },
  {
    name: 'automacao',
    title: 'Automação do jogo',
    level: 'atalhos',
    description: 'Muda a automação do próprio jogo: usar poções (e quais, em ordem), limiar de HP em %, usar revive (e quais), voltar para a hunt, pokébolas a jogar. Só o que você mandar muda.',
    input: {
      conta: CONTA,
      usarPocoes: { type: 'boolean' }, pocoes: { type: 'array', items: { type: 'string' }, description: 'Nomes ou ids das poções, em ordem.' },
      hpLimiar: { type: 'integer', description: 'Usar poção abaixo de X% do HP (10 a 100).' },
      usarRevive: { type: 'boolean' }, revives: { type: 'array', items: { type: 'string' } },
      voltarParaHunt: { type: 'boolean' }, bolas: { type: 'array', items: { type: 'string' } },
    },
    required: ['conta'],
    run: (ctl, a, acc) => automation(ctl, acc, a),
  },
  {
    name: 'enviar_jogo',
    title: 'Pedido direto ao jogo',
    level: 'total',
    description: 'Manda um pedido cru pelo socket do jogo (ex.: {"t":"outland.tier","tier":2}) e espera os eventos pedidos. Bloqueia: gastar diamantes, vender/descartar, mercado de jogadores, conta e "Desistir do Combate".',
    input: {
      conta: CONTA,
      mensagem: { type: 'object', description: 'O pedido, com "t".' },
      esperarEventos: { type: 'array', items: { type: 'string' }, description: 'Tipos de evento (k) que confirmam, ex.: ["outlandTier"].' },
      esperarMs: { type: 'integer' },
    },
    required: ['conta', 'mensagem'],
    run: (ctl, a, acc) => raw(ctl, acc, a),
  },
];

module.exports = { TOOLS, actions, pickHunt, currentTier, BLOCKED };
