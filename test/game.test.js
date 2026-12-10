'use strict';
// O espelho do estado do jogo (src/inject/control.js) e os atalhos (src/main/control/game.js), com um socket de
// mentira que fala o mesmo protocolo do jogo: welcome, estado (deltas) e eventos da batalha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { actions } = require('../src/main/control/game');
const { prime } = require('../src/main/control/catalog');

function page() {
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this.listeners = [];
      FakeWS.last = this;
    }
    addEventListener(type, fn) {
      if (type === 'message') this.listeners.push(fn);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
      this.onSend?.(JSON.parse(data));
    }
    emit(obj) {
      const data = JSON.stringify(obj);
      for (const fn of this.listeners) fn({ data });
    }
  }
  const window = { WebSocket: FakeWS, location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io' } };
  window.top = window;
  const sandbox = { window, location: window.location, URL, setTimeout, clearTimeout, Date, JSON, Promise, Map, Set, WeakMap, WeakRef, Object, Array, Math, Number, String, RegExp, Error };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'inject', 'control.js'), 'utf8'), sandbox);
  const ws = new window.WebSocket('wss://pokeidle.io/ws');
  return { ctl: window.__deckControl, ws, FakeWS };
}

const NOW = 1_800_000_000_000;
const welcome = (over = {}) => ({
  t: 'welcome',
  hunts: [
    { slug: 'geodude', nome: 'Geodude', nivel: 1, especies: [{ nome: 'Geodude' }] },
    { slug: 'diglett', nome: 'Diglett', nivel: 10, especies: [{ nome: 'Diglett' }] },
    { slug: 'rhydon', nome: 'Rhydon', nivel: 100, especies: [{ nome: 'Rhydon' }] },
  ],
  catalogoBolas: [{ id: 1, nome: 'Poke Ball', priceGold: 100, compravel: true }, { id: 5, nome: 'Beast Ball', priceGold: 0, compravel: false }],
  pedrasEvolucao: { WATER: { itemId: 142, nome: 'Water Stone' }, NORMAL: { itemId: 999, nome: 'Normal Stone' } },
  estado: {
    nick: 'teste', level: 12, xp: 5000, gold: 100_000, diamonds: 3, huntSlug: 'geodude', noCentro: false,
    servidorAgora: Date.now(), centroLivreEm: 0, activeId: 7, balls: { 1: 50 }, items: { 200: 10 },
    automation: { autoPotion: false, potionIds: [], hpLimiar: 0.3, autoRevive: false, reviveIds: [], autoVoltarHunt: false, ballIds: [1] },
    pokemons: [
      { id: 7, speciesId: 7, nome: 'Squirtle', level: 41, hp: 80, maxHp: 100, slot: 0, tipos: ['WATER'], ivs: { big: 'x' } },
      { id: 8, speciesId: 74, nome: 'Geodude', level: 5, hp: 0, maxHp: 50, slot: 1 },
      { id: 9, speciesId: 74, nome: 'Geodude', level: 3, hp: 30, maxHp: 30, slot: null },
    ],
    ...over,
  },
});

/** Um ctl de mentira: page() chama a função da página como o app faz pelo executeJavaScript. */
const fakeCtl = (p) => ({ page: async (_id, method, args = []) => JSON.parse(JSON.stringify(await p.ctl[method](...args))) });
const ACC = { id: 'a', name: 'Conta 1' };

prime({
  itens: new Map([
    [200, { id: 200, nome: 'Small Potion', categoria: 'heal', preco: 50 }],
    [205, { id: 205, nome: 'Revive', categoria: 'revive', preco: 600 }],
    [142, { id: 142, nome: 'Water Stone', categoria: 'stone', preco: 5000 }],
  ]),
  especies: new Map([
    [7, { id: 7, nome: 'Squirtle', tipo: 'WATER', evoluiPara: 8, evoluiNivel: 40 }],
    [8, { id: 8, nome: 'Wartortle', tipo: 'WATER', evoluiPara: 9, evoluiNivel: 80 }],
    [74, { id: 74, nome: 'Geodude', tipo: 'ROCK', evoluiPara: 75, evoluiNivel: 40 }],
    [75, { id: 75, nome: 'Graveler', tipo: 'ROCK', evoluiPara: 76, evoluiNivel: 80 }],
  ]),
});

test('espelho: welcome monta o estado, deltas mesclam como o jogo', () => {
  const p = page();
  assert.equal(p.ctl.game().carregado, false);
  p.ws.emit(welcome());
  let s = p.ctl.game();
  assert.equal(s.nivel, 12);
  assert.equal(s.local, 'caca');
  assert.equal(s.area.nome, 'Geodude');
  assert.equal(s.time.length, 2, 'só quem tem slot está no time');
  assert.equal(s.time[0].ativo, true);
  assert.equal(s.time[1].desmaiado, true);
  assert.equal(s.pokemonsNaColecao, 3);
  assert.equal(p.ctl.pokemons().find((x) => x.id === 7).ivs, undefined, 'guarda só o essencial');

  p.ws.emit({ t: 'estado', estado: { gold: 90_000, pkParcial: [{ id: 7, hp: 10 }], pkFora: [9], pkMud: [{ id: 10, speciesId: 1, nome: 'Bulbasaur', level: 1, hp: 1, maxHp: 1, slot: 2 }] } });
  s = p.ctl.game();
  assert.equal(s.ouro, 90_000);
  assert.equal(s.nivel, 12, 'chave ausente não muda');
  assert.equal(s.time.find((x) => x.id === 7).hp, 10);
  assert.equal(s.time.find((x) => x.id === 7).maxHp, 100, 'pkParcial mescla');
  assert.equal(s.pokemonsNaColecao, 3);
  assert.ok(s.time.some((x) => x.nome === 'Bulbasaur'));

  p.ws.emit({ t: 'estado', estado: { noCentro: true } });
  assert.equal(p.ctl.game().local, 'centro');
  p.ws.emit({ t: 'estado', estado: { cheio: true, level: 13, huntSlug: null } });
  s = p.ctl.game();
  assert.equal(s.nivel, 13);
  assert.equal(s.ouro, null, 'cheio recomeça do zero');
  assert.equal(s.local, 'cidade');
});

test('pedido ao jogo: sucesso, recusa e sem resposta', async () => {
  const p = page();
  p.ws.emit(welcome());
  p.ws.onSend = (m) => {
    if (m.t === 'centro.ir') setTimeout(() => p.ws.emit({ t: 'batalha', ev: [{ k: 'ataque' }, { k: 'centro' }] }), 5);
    if (m.t === 'shop.buy') setTimeout(() => p.ws.emit({ t: 'batalha', ev: [{ k: 'aviso', msg: 'loja.semOuro' }] }), 5);
  };
  assert.deepEqual((await p.ctl.command({ t: 'centro.ir' }, ['centro'], 1000)).ok, true);
  const no = await p.ctl.command({ t: 'shop.buy' }, ['compra'], 1000);
  assert.equal(no.ok, false);
  assert.equal(no.recusa, 'loja.semOuro');
  assert.equal((await p.ctl.command({ t: 'nada' }, ['x'], 500)).semResposta, true);
  // As batalhas sem evento de interesse nem são lidas; as de interesse ficam nos eventos.
  assert.ok(p.ctl.game().eventos.some((e) => e.k === 'centro'));
  assert.ok(!p.ctl.game().eventos.some((e) => e.k === 'ataque'));
});

test('atalhos: trocar de área respeita nível, trava e espera', async () => {
  const p = page();
  const ctl = fakeCtl(p);
  p.ws.emit(welcome());
  await assert.rejects(actions.changeArea(ctl, ACC, { area: 'Rhydon' }), /pede nível 100/);
  assert.match(await actions.changeArea(ctl, ACC, { area: 'geodude' }), /já está/);
  await assert.rejects(actions.changeArea(ctl, ACC, { area: 'Pikachu' }), /não achei/);

  // Em combate: a trava não solta no prazo.
  p.ws.emit({ t: 'estado', estado: { servidorAgora: Date.now(), centroLivreEm: Date.now() + 60_000 } });
  await assert.rejects(actions.changeArea(ctl, ACC, { area: 'Diglett', esperarCombate: 0 }), /em combate/);

  // Trava solta: manda hunt.select e confirma pelo evento.
  p.ws.emit({ t: 'estado', estado: { centroLivreEm: Date.now() - 1000 } });
  p.ws.onSend = (m) => {
    if (m.t === 'hunt.select') {
      setTimeout(() => {
        p.ws.emit({ t: 'batalha', ev: [{ k: 'hunt', nome: 'Diglett', trocaLivreEm: Date.now() + 30_000 }] });
        p.ws.emit({ t: 'estado', estado: { huntSlug: m.slug } });
      }, 5);
    }
  };
  assert.match(await actions.changeArea(ctl, ACC, { area: 'Diglett' }), /foi para Diglett/);
  assert.deepEqual(p.ws.sent.at(-1), { t: 'hunt.select', slug: 'diglett' });
  // Depois da troca, a espera do jogo vale.
  await assert.rejects(actions.changeArea(ctl, ACC, { area: 'Geodude' }), /espera/);
});

test('atalhos: Centro nunca desiste; compra confere ouro; evolução confere a pedra', async () => {
  const p = page();
  const ctl = fakeCtl(p);
  p.ws.emit(welcome());
  p.ws.onSend = (m) => {
    const reply = { 'centro.ir': { k: 'centro' }, 'shop.buy': { k: 'compra', nome: 'Small Potion', qtd: m.qty, gasto: m.qty * 50 }, 'pokemon.evoluir': { k: 'evolucao', de: 'Squirtle', nome: 'Wartortle' } }[m.t];
    if (reply) setTimeout(() => p.ws.emit({ t: 'batalha', ev: [reply] }), 5);
  };
  assert.match(await actions.goCenter(ctl, ACC, {}), /sem perder XP/);
  assert.ok(!p.ws.sent.some((m) => m.t === 'centro.desistir'));

  await assert.rejects(actions.buy(ctl, ACC, { item: 'Small Potion', quantidade: 5000 }), /custa 250\.000/);
  await assert.rejects(actions.buy(ctl, ACC, { item: 'Water Stone', quantidade: 1 }), /não é vendido/);
  await assert.rejects(actions.buy(ctl, ACC, { item: 'Beast Ball', quantidade: 1 }), /não é vendida/);
  assert.match(await actions.buy(ctl, ACC, { item: 'small potion', quantidade: 100 }), /comprou 100× Small Potion/);
  assert.deepEqual(p.ws.sent.at(-1), { t: 'shop.buy', kind: 'item', id: 200, qty: 100 });
  assert.match(await actions.buy(ctl, ACC, { item: 'Poke Ball', quantidade: 10 }), /comprou/);
  assert.deepEqual(p.ws.sent.at(-1), { t: 'shop.buy', kind: 'ball', id: 1, qty: 10 });

  await assert.rejects(actions.evolve(ctl, ACC, {}), /falta 1 Water Stone/);
  p.ws.emit({ t: 'estado', estado: { items: { 200: 10, 142: 1 } } });
  assert.match(await actions.evolve(ctl, ACC, {}), /Squirtle evoluiu para Wartortle/);
  assert.deepEqual(p.ws.sent.at(-1), { t: 'pokemon.evoluir', pokemonId: 7, alvoId: 8 });
  await assert.rejects(actions.evolve(ctl, ACC, { pokemon: 'Geodude' }), /nível 5; evolui no 40/);
});

test('atalhos: automação manda o objeto inteiro com a mudança', async () => {
  const p = page();
  const ctl = fakeCtl(p);
  p.ws.emit(welcome());
  p.ws.onSend = (m) => {
    if (m.t === 'auto.set') {
      const { t, ...auto } = m;
      setTimeout(() => p.ws.emit({ t: 'estado', estado: { automation: auto } }), 5);
    }
  };
  const out = await actions.automation(ctl, ACC, { usarPocoes: true, pocoes: ['Small Potion'], hpLimiar: 60, usarRevive: true, revives: ['Revive'] });
  assert.equal(out.usarPocoes, true);
  assert.equal(out.hpLimiarPct, 60);
  assert.deepEqual(out.pocoes, [200]);
  assert.deepEqual(out.revives, [205]);
  assert.deepEqual(p.ws.sent.at(-1).ballIds, [1], 'o resto da automação vai junto');
  await assert.rejects(actions.automation(ctl, ACC, { revives: ['Small Potion'] }), /não achei/);
});

test('pedido direto: o que gasta diamante, vende ou desiste é bloqueado', async () => {
  const p = page();
  const ctl = fakeCtl(p);
  p.ws.emit(welcome());
  for (const t of ['centro.desistir', 'passe.comprarVip', 'market.comprarLote', 'pokemon.vender', 'prey.desbloquear']) {
    await assert.rejects(actions.raw(ctl, ACC, { mensagem: { t } }), /bloqueado/);
  }
  const r = await actions.raw(ctl, ACC, { mensagem: { t: 'outland.tier', tier: 2 }, esperarMs: 600 });
  assert.equal(r.enviado, true);
  assert.deepEqual(p.ws.sent.at(-1), { t: 'outland.tier', tier: 2 });
});

test('piloto: área por nível, estoque, automação, evolução e regra de caixa', async () => {
  const { Pilot } = require('../src/main/control/pilot');
  const { Store } = require('../src/main/store');
  const p = page();
  const config = Store.normalize({});
  const acc = config.accounts[0];
  config.pilot.on[acc.id] = true;
  config.pilot.plan.faixas = [
    { nivel: 1, area: 'Geodude', pocoes: 0, revives: 0 },
    { nivel: 10, area: 'Diglett', pocoes: 50, revives: 0 },
    { nivel: 100, area: 'Rhydon', pocoes: 0, revives: 0, ouroMinimo: 300_000, recuo: 'Diglett' },
  ];
  const log = [];
  const deck = { config, store: { save() { }, account: (id) => config.accounts.find((a) => a.id === id) }, modules: {}, scheduleRefresh() { } };
  const ctl = {
    deck,
    ...fakeCtl(p),
    gameWc: () => ({}),
    serial: (_id, fn) => fn(),
    record: (e) => log.push(`${e.tool.name}:${e.ok ? 'ok' : 'erro'}:${typeof e.result === 'string' ? e.result : ''}`),
  };
  const pilot = new Pilot(ctl);
  p.ws.emit(welcome({ items: { 200: 10, 142: 1 } }));
  p.ws.onSend = (m) => {
    const ev = {
      'shop.buy': { k: 'compra', nome: 'Small Potion', qtd: m.qty, gasto: m.qty * 50 },
      'hunt.select': { k: 'hunt', nome: m.slug, trocaLivreEm: 0 },
      'pokemon.evoluir': { k: 'evolucao', de: 'Squirtle', nome: 'Wartortle' },
      'passe.resgatar': null,
      'centro.curar': { k: 'curado' },
    }[m.t];
    setTimeout(() => {
      if (m.t === 'auto.set') { const { t, ...auto } = m; p.ws.emit({ t: 'estado', estado: { automation: auto } }); }
      if (m.t === 'passe.resgatar') p.ws.emit({ t: 'passe', resgate: { degrau: 1, premios: [{ tipo: 'coins', qtd: 250000 }] } });
      if (ev) p.ws.emit({ t: 'batalha', ev: [ev] });
      if (m.t === 'shop.buy') p.ws.emit({ t: 'estado', estado: { items: { 200: 10 + m.qty, 142: 1 } } });
      if (m.t === 'hunt.select') p.ws.emit({ t: 'estado', estado: { huntSlug: m.slug } });
      if (m.t === 'pokemon.evoluir') p.ws.emit({ t: 'estado', estado: { items: { 200: 60 }, pkParcial: [{ id: 7, speciesId: 8, nome: 'Wartortle' }] } });
    }, 5);
  };
  await pilot.cycle(acc);
  const sent = p.ws.sent.map((m) => m.t);
  assert.deepEqual(sent, ['auto.set', 'shop.buy', 'passe.resgatar', 'pokemon.evoluir', 'hunt.select'], log.join('\n'));
  assert.equal(p.ws.sent[1].qty, 50, 'compra até 1,2× o mínimo (60) menos o que tem (10)');
  assert.equal(p.ws.sent[4].slug, 'diglett');
  assert.ok(!sent.includes('centro.desistir'));
  assert.equal(p.ws.sent[0].hpLimiar, 0.6);
  assert.deepEqual(p.ws.sent[0].potionIds, [200]);

  // A volta seguinte: nada a fazer.
  p.ws.sent.length = 0;
  await pilot.cycle(acc);
  assert.deepEqual(p.ws.sent.map((m) => m.t), [], log.join('\n'));
  assert.match(pilot.rt(acc.id).status, /^ok/);

  // Regra de caixa: nível 100 com pouco ouro recua para Diglett; com ouro volta para Rhydon.
  pilot.rt(acc.id).areaAt = 0;
  p.ws.emit({ t: 'estado', estado: { level: 100, gold: 100_000 } });
  await pilot.cycle(acc);
  assert.equal(pilot.rt(acc.id).alvo, 'Diglett');
  assert.deepEqual(p.ws.sent.map((m) => m.t), []);
  p.ws.emit({ t: 'estado', estado: { gold: 700_000 } });
  await pilot.cycle(acc);
  assert.equal(pilot.rt(acc.id).alvo, 'Rhydon');
  assert.deepEqual(p.ws.sent.map((m) => m.slug), ['rhydon']);
});

test('Outland: "Outland 3" escolhe uma área da Outland e o tier 103', async () => {
  const { pickHunt, currentTier } = require('../src/main/control/game');
  const list = [{ slug: 'rhydon', nome: 'Rhydon', nivel: 100 }, { slug: 'o-b', nome: 'Brute Rhydon', nivel: 150, area: 'outland' }, { slug: 'o-a', nome: 'Ancient Pupitar', nivel: 150, area: 'outland' }];
  const h = pickHunt(list, 'Outland 3');
  assert.equal(h.area, 'outland');
  assert.equal(h.tier, 103);
  assert.equal(h.tierNivel, 750);
  assert.equal(pickHunt(list, 'outland').tier, null);
  assert.throws(() => pickHunt(list, 'Outland 99'), /de 1 a 40/);
  assert.equal(currentTier({}), 101, 'sem tier escolhido = Outland 1');
  assert.equal(currentTier({ outlandTier: 104 }), 104);
  assert.equal(currentTier({ outlandTier: 2 }), 104, 'degrau antigo 2 = nível 1000 = Outland 4');
});
