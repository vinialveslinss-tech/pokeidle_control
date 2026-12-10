'use strict';
// A recompra de uma conta. Vale na hora, sem botão de salvar. Mesmas regras da tela do original.
const api = window.deckApi;
const id = new URLSearchParams(location.search).get('id');
const $ = (x) => document.getElementById(x);
const MAX_STOCK = 10_000_000;
const MAX_GOLD = 1_000_000_000_000;
const GOLDEN = 70070;
const KNOWN_BALLS = [1, 2, 3, 4].map((i) => ({ id: i, name: ['Poke Ball', 'Great Ball', 'Super Ball', 'Ultra Ball'][i - 1], price: 0, have: 0 }));
const KNOWN_POTIONS = [
  { id: 200, name: 'Small Potion', price: 50, heal: 60 }, { id: 201, name: 'Great Potion', price: 150, heal: 150 },
  { id: 202, name: 'Ultra Potion', price: 400, heal: 400 }, { id: 203, name: 'Hyper Potion', price: 800, heal: 1000 },
  { id: 204, name: 'Ultimate Potion', price: 1500, heal: 3000 }, { id: GOLDEN, name: 'Golden Potion', price: 0, healPct: 0.5, golden: true },
];
const n = (v) => Math.round(v).toLocaleString('pt-BR');
const money = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (offers) => (offers || []).filter((o) => !o.golden).reduce((t, o) => t + o.have, 0);
let config = null;
let status = null;
let fullLog = false;

const sw = { on: $('on'), balls: $('balls-on'), revives: $('revives-on'), potions: $('potions-on') };
const isOn = (b) => b.getAttribute('aria-checked') === 'true';
const setSw = (b, on) => b.setAttribute('aria-checked', String(!!on));
const counts = ['balls-keep', 'balls-below', 'revives-keep', 'revives-below', 'potions-keep', 'potions-below', 'gold-floor'].map($);
const readCount = (input, max) => Math.min(max, Number(input.value.replace(/\D/g, '')) || 0);

function potionText(p) {
  const price = p.price > 0 ? ` · ${n(p.price)} ouro` : '';
  if (p.golden) return `${p.name}${price} · cura ${Math.round((p.healPct ?? 0.5) * 100)}% do HP`;
  return `${p.name}${price} · ${n(p.heal ?? 0)} HP`;
}

function fill(select, options, selected) {
  if (!options.some((o) => o.id === selected)) options.push({ id: selected, text: `item ${selected}` });
  const same = select.options.length === options.length && options.every((o, i) => select.options[i].value === String(o.id) && select.options[i].text === o.text);
  if (!same && document.activeElement !== select) select.replaceChildren(...options.map((o) => new Option(o.text, String(o.id))));
  if (document.activeElement !== select) select.value = String(selected);
}

function showConfig(c) {
  setSw(sw.on, c.on); setSw(sw.balls, c.balls.on); setSw(sw.revives, c.revives.on); setSw(sw.potions, c.potions.on);
  $('potion-first').checked = c.potionFirst;
  $('balls-keep').value = n(c.balls.keep); $('balls-below').value = n(c.balls.below);
  $('revives-keep').value = n(c.revives.keep); $('revives-below').value = n(c.revives.below);
  $('potions-keep').value = n(c.potions.keep); $('potions-below').value = n(c.potions.below);
  $('gold-floor').value = n(c.goldFloor);
}

function showStock(kind, rule, have) {
  $(`${kind}-have`).textContent = `Na mochila ${have === null ? '—' : n(have)}`;
  const low = have !== null && have < rule.below;
  $(`${kind}-rule`).textContent = !rule.on ? 'não recompra'
    : have === null ? `mantém ${n(rule.keep)}, compra abaixo de ${n(rule.below)}`
      : low ? `abaixo do limite: comprando até ${n(rule.keep)}` : `ok até cair abaixo de ${n(rule.below)}`;
  const scale = Math.max(rule.keep, rule.below, have ?? 0, 1);
  const meter = $(`${kind}-meter`);
  meter.classList.toggle('low', low);
  meter.querySelector('.fill').style.width = `${have === null ? 0 : (have / scale) * 100}%`;
  meter.querySelector('.mark').style.left = `calc(${(rule.below / scale) * 100}% - 1px)`;
  $(`${kind}-item`).classList.toggle('disabled', !rule.on);
}

function show() {
  if (!config) return;
  const s = status;
  const connected = !!s?.connected;
  const golden = config.potions.id === GOLDEN;
  $('banner').className = `banner ${!config.on ? '' : connected && !s?.paused ? 'ok' : 'warn'}`;
  $('banner-title').textContent = config.on ? 'Recompra ligada' : 'Recompra desligada';
  $('state').textContent = !config.on ? 'Ligada, ela confere o estoque a cada segundo e compra o que faltar.'
    : !connected ? 'Esperando o jogo conectar: a conta precisa estar no jogo, não na tela de login.'
      : s.paused ? 'Em pausa: 3 compras seguidas não deram certo. Volta sozinha em 2 min; veja o registro.'
        : `Comprando${s.nick ? ` na conta ${s.nick}` : ''} · confere a cada segundo`;
  $('gold').textContent = connected ? n(s.gold ?? 0) : '—';
  const balls = s?.balls?.length ? s.balls : KNOWN_BALLS;
  fill($('ball'), balls.map((b) => ({ id: b.id, text: b.price > 0 ? `${b.name} · ${n(b.price)} ouro` : b.name || `bola ${b.id}` })), config.balls.id);
  const potions = s?.potions?.length ? s.potions : KNOWN_POTIONS;
  fill($('potion'), [{ id: 0, text: 'Melhor custo-benefício (automático)' }, ...potions.map((p) => ({ id: p.id, text: potionText(p) }))], config.potions.id);
  $('potions-keep-label').firstChild.textContent = golden ? 'Manter (só Golden)' : 'Manter';
  showStock('balls', config.balls, connected ? s.balls?.find((b) => b.id === config.balls.id)?.have ?? 0 : null);
  showStock('revives', config.revives, connected ? sum(s.revives) : null);
  const goldenOffer = s?.potions?.find((p) => p.golden);
  showStock('potions', config.potions, connected ? (golden ? goldenOffer?.have ?? 0 : sum(s.potions)) : null);
  const revives = s?.revives || [];
  $('revives-info').textContent = connected && revives.length ? `${revives.map((r) => `${r.name} ${n(r.have)}`).join(' · ')}\nCompra: ${revives[0].name}, ${n(revives[0].price)} ouro` : '';
  const lines = [];
  if (connected) {
    if (golden) lines.push(goldenOffer ? 'Golden Potion: conta só ela, por quantidade.' : 'A Golden Potion não está à venda no NPC.');
    else if (s.maxHp != null && s.threshold != null) {
      const costs = (s.potions || []).filter((p) => p.cost != null && !p.golden).sort((a, b) => a.cost - b.cost);
      lines.push(`Ouro por HP útil no pokémon ativo (${n(s.maxHp)} HP, poção abaixo de ${Math.round(s.threshold * 100)}%): ${costs.map((p) => `${p.name} ${money(p.cost)}`).join(' · ')}`);
    }
    const chosen = s.potions?.find((p) => p.id === s.potionId);
    if (chosen) lines.push(`Compra: ${chosen.name}${s.queueFirst === chosen.id ? ' (1ª na fila do "Usar Poções")' : ''}`);
  }
  $('potions-info').textContent = lines.join('\n');
  const all = s?.log || [];
  const shown = fullLog ? all : all.filter((l) => l.includes(' comprou ')).slice(-4);
  const log = $('log');
  const text = shown.length ? shown.join('\n') : fullLog ? 'Nada no registro ainda.' : 'Nenhuma compra ainda.';
  log.classList.toggle('full', fullLog);
  if (log.textContent !== text) { log.textContent = text; log.scrollTop = log.scrollHeight; }
  $('log-title').textContent = fullLog ? 'Registro' : 'Últimas compras';
  $('log-toggle').textContent = fullLog ? 'Mostrar só as compras' : 'Ver registro completo';
}

function read() {
  return {
    on: isOn(sw.on),
    balls: { on: isOn(sw.balls), id: Number($('ball').value), keep: readCount($('balls-keep'), MAX_STOCK), below: readCount($('balls-below'), MAX_STOCK) },
    revives: { on: isOn(sw.revives), id: 0, keep: readCount($('revives-keep'), MAX_STOCK), below: readCount($('revives-below'), MAX_STOCK) },
    potions: { on: isOn(sw.potions), id: Number($('potion').value), keep: readCount($('potions-keep'), MAX_STOCK), below: readCount($('potions-below'), MAX_STOCK) },
    potionFirst: $('potion-first').checked,
    goldFloor: readCount($('gold-floor'), MAX_GOLD),
  };
}

async function apply() {
  config = read();
  show();
  config = await api.invoke('restock-set', id, config);
  showConfig(config);
  show();
}

for (const b of Object.values(sw)) b.addEventListener('click', () => { setSw(b, !isOn(b)); apply(); });
$('potion-first').addEventListener('change', apply);
for (const s of [$('ball'), $('potion')]) s.addEventListener('change', apply);
for (const input of counts) {
  input.addEventListener('change', apply);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}
$('log-toggle').addEventListener('click', () => { fullLog = !fullLog; show(); });
api.on('restock-status', (s) => { status = s; show(); });
api.invoke('restock-get', id).then((info) => {
  if (!info) return;
  document.title = `Recompra · ${info.name}`;
  config = info.config;
  status = info.status;
  showConfig(config);
  show();
});
