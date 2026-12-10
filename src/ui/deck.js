'use strict';
// A barra do deck: botões de cima, o cabeçalho de cada conta e o consumo embaixo. As páginas do jogo
// ficam por cima desta página, nos retângulos que o deck calcula; aqui só se desenha o que fica em volta.

const api = window.deckApi;
const $ = (s) => document.querySelector(s);
const nf = new Intl.NumberFormat('pt-BR');
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const pct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const NOTE_MS = 4500;

let view = null;
const reports = new Map();
const notes = new Map();
let metrics = null;
let editing = null; // id da conta com o nome em edição
let drag = null;

const action = (name) => api.invoke('action', name);
const menuAt = (kind, el, id) => {
  const r = el.getBoundingClientRect();
  api.invoke('menu', kind, r.left, r.bottom, id);
};

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function uptime(since) {
  const min = Math.floor((Date.now() - since) / 60000);
  return min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}` : `${min} min`;
}

const cpuText = (cpu) => (metrics ? pct.format(cpu / (metrics.totals.cores || 1)) : '0') + '%';

function dotClass(pane) {
  if (pane.off) return 'dot';
  if (reports.get(pane.id)?.login) return 'dot login';
  return pane.status === 'ok' ? 'dot ok' : 'dot loading';
}

function restockChip(pane) {
  const r = reports.get(pane.id)?.restock;
  let cls = 'chip cart';
  let label = '🛒 Recompra';
  let title = 'Recompra desligada: clique para configurar (pokébolas, revives e poções no Market do NPC)';
  if (pane.restockOn) {
    if (!r?.connected) { cls += ' warn'; label = '🛒 Esperando'; title = 'Recompra ligada: esperando o jogo conectar'; }
    else if (r.paused) { cls += ' warn'; label = '🛒 Em pausa'; title = 'Recompra em pausa: 3 compras seguidas falharam (volta em 2 min)'; }
    else { cls += ' ok'; label = '🛒 Ligada'; title = 'Recompra ligada'; }
    if (r?.last) title += `\n${r.last}`;
  }
  const chip = el('span', { className: cls, textContent: label, title });
  chip.addEventListener('click', (e) => { e.stopPropagation(); action(`acc:restock:${pane.id}`); });
  return chip;
}

function chipsFor(pane) {
  const out = [];
  const rep = reports.get(pane.id);
  if (pane.off) return [el('span', { className: 'chip', textContent: 'desligada' })];
  if (rep?.login) out.push(el('span', { className: 'chip warn', textContent: 'faça login' }));
  if (rep?.connected && rep.gold != null) out.push(el('span', { className: 'chip', textContent: `💰 ${compact.format(rep.gold)}`, title: `${nf.format(rep.gold)} de ouro${rep.nick ? ` · ${rep.nick}` : ''}` }));
  if (pane.startedAt) out.push(el('span', { className: 'chip', textContent: `⏱ ${uptime(pane.startedAt)}`, title: 'Rodando há' }));
  const m = metrics?.accounts?.[pane.id];
  if (m) out.push(el('span', { className: 'chip', textContent: `${nf.format(m.mem)} MB · ${cpuText(m.cpu)}`, title: 'RAM e CPU desta conta (página do jogo e seus iframes)' }));
  if (rep?.ultra === 'on') out.push(el('span', { className: 'chip on', textContent: 'ULTRA', title: 'Modo ULTRA Economia ligado nesta conta' }));
  if (pane.state === 'hidden') out.push(el('span', { className: 'chip', textContent: 'escondida', title: 'Escondida: não desenha nada, mas continua caçando' }));
  out.push(restockChip(pane));
  return out;
}

function actionButton(text, title, onClick, on = false) {
  const b = el('button', { type: 'button', textContent: text, title, className: on ? 'on' : '' });
  b.setAttribute('aria-label', title);
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e, b); });
  b.addEventListener('dblclick', (e) => e.stopPropagation());
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  return b;
}

function startRename(id) {
  editing = id;
  render();
}

function nameNode(pane) {
  if (editing !== pane.id) {
    const span = el('span', { className: 'name', textContent: pane.name, title: 'Duplo clique para renomear' });
    span.addEventListener('dblclick', (e) => { e.stopPropagation(); startRename(pane.id); });
    return span;
  }
  const input = el('input', { className: 'name-edit', value: pane.name, maxLength: 40 });
  const finish = (save) => {
    if (editing !== pane.id) return;
    editing = null;
    if (save && input.value.trim()) api.invoke('rename', pane.id, input.value.trim());
    render();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  setTimeout(() => { input.focus(); input.select(); });
  return input;
}

function paneNode(pane) {
  const r = pane.rect;
  const node = el('div', { className: 'pane' + (pane.selected && view.panes.filter((p) => p.rect && !p.off).length > 1 ? ' selected' : '') });
  node.dataset.id = pane.id;
  Object.assign(node.style, { left: `${r.x}px`, top: `${r.y - view.topBar}px`, width: `${r.w}px`, height: `${r.h}px` });
  const note = notes.get(pane.id);
  const showNote = note && note.until > Date.now();
  const head = el('div', { className: 'head' },
    el('span', { className: dotClass(pane) }),
    nameNode(pane),
    showNote ? el('span', { className: 'note', textContent: note.text, title: note.text }) : el('div', { className: 'chips' }, ...chipsFor(pane)),
    el('div', { className: 'actions' },
      actionButton(pane.muted ? '🔇' : '🔊', pane.muted ? 'Ligar o som' : 'Silenciar', () => action(`acc:mute:${pane.id}`), pane.muted),
      actionButton(pane.focused ? '🗗' : '⛶', pane.focused ? 'Voltar para a grade' : 'Ampliar esta conta', () => action(`acc:focus:${pane.id}`)),
      actionButton('⟳', 'Recarregar a página (F5)', () => action(`acc:reload:${pane.id}`)),
      actionButton('⏻', pane.off ? 'Ligar a conta' : 'Desligar a conta', () => action(`acc:power:${pane.id}`), !pane.off),
      actionButton('⋯', 'Mais opções da conta', (_e, b) => menuAt('account', b, pane.id)),
    ),
  );
  head.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    api.invoke('menu', 'account', e.clientX, e.clientY, pane.id);
  });
  head.addEventListener('dblclick', () => action(`acc:focus:${pane.id}`));
  head.addEventListener('click', () => api.invoke('select', pane.id));
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || editing) return;
    drag = { id: pane.id, x: e.clientX, y: e.clientY, active: false };
  });
  node.append(head);
  if (pane.off || pane.status !== 'ok') {
    const body = el('div', { className: 'body' });
    if (pane.off) {
      body.append(el('div', { textContent: 'Conta desligada: a página está fechada e não gasta nada.' }));
      body.append(actionButton('Ligar a conta', 'Ligar a conta', () => action(`acc:power:${pane.id}`)));
    } else {
      body.append(el('div', { textContent: 'Carregando o jogo…' }));
    }
    node.append(body);
  }
  return node;
}

function renderTop() {
  for (const b of document.querySelectorAll('#layouts button')) b.classList.toggle('on', b.dataset.layout === view.layout);
  $('#zoom').textContent = `${Math.round(view.zoom * 100)}%`;
  $('#add').disabled = !view.canAdd;
  $('#ultra').classList.toggle('on', view.ultra);
  $('#motion').classList.toggle('on', view.reduceMotion);
  $('#echo').classList.toggle('on', view.echo);
  const ai = view.ai;
  $('#ia').className = !ai ? '' : ai.error ? 'bad' : ai.paused ? 'warn' : (ai.enabled && ai.listening) || ai.pilot || ai.manager ? 'on' : '';
  const parts = [];
  if (ai?.pilot) parts.push(`🧭 Piloto ${ai.pilot}`);
  parts.push(ai?.paused ? '🤖 IA pausada' : ai?.manager ? '🤖 Gerente' : '🤖 IA');
  $('#ia').textContent = parts.join(' · ');
  $('#ia').title = 'IA e piloto automático: ligar o piloto por conta, o gerente IA, conectar uma IA, permissões e registro';
  const p = view.perf;
  $('#profile').textContent = `Destaque ${p.fpsFocus ? p.fpsFocus + ' fps' : 'sem limite'} · outras ${p.fpsGrid} fps · ${p.ultraHidden ? 'ULTRA nas escondidas' : 'sem ULTRA automático'}${p.memGuardMb ? ` · guarda ${p.memGuardMb} MB` : ''}${p.gpu ? '' : ' · sem GPU'}`;
}

function renderBottom() {
  if (!metrics) return;
  const t = metrics.totals;
  const total = t.game + t.app;
  $('#mem').innerHTML = '';
  $('#mem').append(
    'RAM ', el('b', { textContent: `${nf.format(total)} MB` }),
    ` · jogo ${nf.format(t.game)} · app ${nf.format(t.app)} (GPU ${nf.format(t.gpu)}) · CPU `,
    el('b', { textContent: cpuText(t.cpu) }),
    ` · ${t.processes} processos`,
  );
}

function render() {
  if (!view) return;
  renderTop();
  const panes = $('#panes');
  const nodes = view.panes.filter((p) => p.rect).map(paneNode);
  panes.replaceChildren(...nodes);
  renderBottom();
}

// ---------- arrastar um cabeçalho sobre outro troca as contas de lugar ----------

addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) drag.active = true;
  if (!drag.active) return;
  for (const p of document.querySelectorAll('.pane')) {
    const head = p.querySelector('.head').getBoundingClientRect();
    const over = p.dataset.id !== drag.id && e.clientX >= head.left && e.clientX <= head.right && e.clientY >= head.top && e.clientY <= head.bottom;
    p.classList.toggle('drop', over);
  }
});
addEventListener('pointerup', () => {
  if (drag?.active) {
    const target = document.querySelector('.pane.drop');
    if (target) api.invoke('swap', drag.id, target.dataset.id);
    for (const p of document.querySelectorAll('.pane.drop')) p.classList.remove('drop');
  }
  drag = null;
});

// ---------- botões de cima ----------

$('#add').addEventListener('click', () => action('deck:add'));
for (const b of document.querySelectorAll('#layouts button')) b.addEventListener('click', () => action(`deck:layout:${b.dataset.layout}`));
$('#zoom-in').addEventListener('click', () => action('deck:zoom:in'));
$('#zoom-out').addEventListener('click', () => action('deck:zoom:out'));
$('#zoom').addEventListener('click', () => menuAt('zoom', $('#zoom')));
$('#ultra').addEventListener('click', () => action('deck:ultra'));
$('#motion').addEventListener('click', () => action('deck:motion'));
$('#echo').addEventListener('click', () => action('deck:echo'));
$('#perf').addEventListener('click', () => menuAt('perf', $('#perf')));
$('#ia').addEventListener('click', () => action('deck:ia'));
$('#more').addEventListener('click', () => menuAt('deck', $('#more')));

// ---------- eventos do deck ----------

api.on('deck', (v) => { view = v; render(); });
api.on('report', ({ id, report }) => { reports.set(id, report); render(); });
api.on('metrics', (m) => {
  metrics = m;
  if (!editing) render();
  else renderBottom();
});
api.on('note', ({ id, text }) => {
  notes.set(id, { text, until: Date.now() + NOTE_MS });
  render();
  setTimeout(render, NOTE_MS + 50);
});
api.on('rename', ({ id }) => startRename(id));

api.invoke('state').then((s) => {
  view = s.view;
  for (const [id, r] of Object.entries(s.reports || {})) reports.set(id, r);
  metrics = s.metrics;
  render();
});
setInterval(render, 30_000); // o "rodando há"
