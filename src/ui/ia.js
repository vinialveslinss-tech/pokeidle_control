'use strict';
// Janela IA: liga/desliga e pausa o acesso, mostra como conectar cada IA, as permissões e o registro.
const api = window.deckApi;
const $ = (x) => document.getElementById(x);
const LEVELS = [['nenhum', 'Nada'], ['ler', 'Só olhar'], ['atalhos', 'Atalhos do jogo (área, Centro, compra…)'], ['total', 'Tudo (como uma pessoa)']];
const LEVEL_NAME = { ler: 'olhar', atalhos: 'atalhos', total: 'tudo' };
let info = null;
let client = 'claude-code';
let showToken = false;

const json = (o) => JSON.stringify(o, null, 2);

/** Como cada IA conecta. HTTP direto quando a IA aceita cabeçalho; senão, a ponte por stdio (node). */
function clients(i) {
  const auth = `Bearer ${i.token}`;
  const bridge = { command: 'node', args: [i.bridge] };
  return [
    ['claude-code', 'Claude Code / Orca', `claude mcp add --transport http pokeidle ${i.url} --header "Authorization: ${auth}"`, 'Rode no terminal. Vale também para o Claude Code dentro do Orca.'],
    ['claude-desktop', 'Claude Desktop', json({ mcpServers: { pokeidle: bridge } }), 'Configurações → Desenvolvedor → Editar configuração (claude_desktop_config.json). Precisa do Node instalado.'],
    ['cursor', 'Cursor', json({ mcpServers: { pokeidle: { url: i.url, headers: { Authorization: auth } } } }), 'Arquivo ~/.cursor/mcp.json'],
    ['vscode', 'VS Code (Copilot)', json({ servers: { pokeidle: { type: 'http', url: i.url, headers: { Authorization: auth } } } }), 'Arquivo .vscode/mcp.json (ou "MCP: Add Server").'],
    ['gemini', 'Gemini CLI', json({ mcpServers: { pokeidle: { httpUrl: i.url, headers: { Authorization: auth } } } }), 'Arquivo ~/.gemini/settings.json'],
    ['codex', 'Codex CLI', `[mcp_servers.pokeidle]\ncommand = "node"\nargs = [${JSON.stringify(i.bridge)}]`, 'Arquivo ~/.codex/config.toml'],
    ['lmstudio', 'LM Studio / modelo local', json({ mcpServers: { pokeidle: bridge } }), 'LM Studio → Program → Install → Edit mcp.json. Use um modelo com suporte a ferramentas.'],
    ['api', 'Outra IA / scripts (HTTP)', [
      `curl -H "Authorization: ${auth}" http://127.0.0.1:${i.port}/api/ferramentas`,
      '',
      `curl -X POST -H "Authorization: ${auth}" -H "Content-Type: application/json" -d "{\\"conta\\":1}" http://127.0.0.1:${i.port}/api/ferramentas/ler_tela`,
    ].join('\n'), 'Para n8n, scripts ou uma IA com "function calling": a lista mostra cada ferramenta com os parâmetros em JSON Schema.\nChatGPT na web só conecta a servidores públicos (HTTPS); aqui o acesso é só deste PC.'],
  ];
}

function render() {
  if (!info) return;
  const listening = info.enabled && info.listening;
  $('on').setAttribute('aria-checked', String(info.enabled));
  $('banner').className = 'banner ' + (info.error ? 'bad' : !info.enabled ? '' : info.paused ? 'warn' : 'ok');
  $('title').textContent = !info.enabled ? 'Acesso de IA desligado' : info.paused ? 'IA pausada (só olhando)' : 'Acesso de IA ligado';
  $('state').textContent = info.error ? `Não abriu: ${info.error}` : listening ? `${info.url} · só deste PC, com token` : 'Nenhuma IA consegue falar com o app.';
  $('pause').textContent = info.paused ? 'Retomar IA' : 'Pausar IA';
  $('pause').disabled = !info.enabled;

  const list = clients(info);
  if (!list.some((c) => c[0] === client)) client = list[0][0];
  $('tabs').replaceChildren(...list.map(([key, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-pressed', String(key === client));
    b.addEventListener('click', () => { client = key; render(); });
    return b;
  }));
  const [, , snippet, where] = list.find((c) => c[0] === client);
  $('snippet').textContent = showToken ? snippet : snippet.split(info.token).join('<token>');
  $('where').textContent = where;
  $('token').textContent = showToken ? info.token : '•'.repeat(24);
  $('show').textContent = showToken ? 'Esconder' : 'Mostrar';

  $('access').replaceChildren(...info.accounts.map((a) => {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = `${a.numero}. ${a.name}${a.off ? ' (desligada)' : ''}`;
    const cell = document.createElement('td');
    const sel = document.createElement('select');
    for (const [v, label] of LEVELS) sel.append(new Option(label, v, false, v === a.access));
    sel.addEventListener('change', () => set({ access: { [a.id]: sel.value } }));
    cell.append(sel);
    tr.append(name, cell);
    return tr;
  }));

  $('tools').replaceChildren(...info.tools.map((t) => {
    const s = document.createElement('span');
    s.className = 'chip';
    s.textContent = t.name + (t.level ? ` · ${LEVEL_NAME[t.level]}` : '');
    s.title = t.title;
    return s;
  }));
  renderLog();
}

function renderLog() {
  const box = $('log');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  box.textContent = info.log.length ? info.log.join('\n') : 'Nada ainda.';
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function set(patch) {
  info = await api.invoke('ia-set', patch);
  render();
}

async function load() {
  info = await api.invoke('ia-get');
  render();
}

$('on').addEventListener('click', () => set({ enabled: !info.enabled }));
$('pause').addEventListener('click', () => set({ paused: !info.paused }));
$('show').addEventListener('click', () => { showToken = !showToken; render(); });
$('copy').addEventListener('click', () => {
  api.invoke('copy', clients(info).find((c) => c[0] === client)[2]);
  $('copy').textContent = 'Copiado';
  setTimeout(() => { $('copy').textContent = 'Copiar'; }, 1500);
});
$('copy-token').addEventListener('click', () => api.invoke('copy', info.token));
$('new-token').addEventListener('click', () => {
  if (confirm('Gerar um token novo? As IAs já conectadas param até você colar a configuração nova.')) set({ newToken: true });
});
$('open-log').addEventListener('click', () => api.invoke('ia-open-log'));

api.on('ia-log', (entry) => {
  if (!info) return;
  info.log.push(entry.line);
  if (info.log.length > 200) info.log.shift();
  renderLog();
});
api.on('ia-changed', load);
load();

// ---------- piloto automático ----------

let pilot = null;
let planDraft = null; // o plano em edição (só vai para o app no Salvar)
const PLAN_FLAGS = ['trocarArea', 'comprar', 'evoluir', 'passe', 'ajustarAutomacao'];
const fmtN = (n) => (typeof n === 'number' ? n.toLocaleString('pt-BR') : '—');
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
};

function fillSelect(sel, options, value) {
  sel.replaceChildren(...options.map(([v, label]) => new Option(label, v, false, String(v) === String(value))));
}

function renderPilot() {
  if (!pilot) return;
  fillSelect($('p-interval'), [1, 2, 3, 5, 10, 15, 30, 60].map((m) => [m, `${m} min`]), pilot.intervalMin);
  $('p-accounts').replaceChildren(...pilot.accounts.map((a) => {
    const sw = el('button', { className: 'switch', role: 'switch', title: a.on ? 'Desligar o piloto nesta conta' : 'Ligar o piloto nesta conta' });
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(a.on));
    sw.setAttribute('aria-label', `Piloto na ${a.name}`);
    sw.disabled = a.off;
    sw.addEventListener('click', () => setPilot({ on: { [a.id]: !a.on } }));
    const facts = [];
    if (a.nivel !== null) facts.push(`nível ${a.nivel}`);
    if (a.local) facts.push(a.local === 'caca' ? `caçando em ${a.area || '?'}` : `no ${a.local}`);
    if (a.on && a.alvo) facts.push(`alvo: ${a.alvo}${a.recuo ? ' (recuo de caixa)' : ''}`);
    if (a.ouro !== null) facts.push(`ouro ${fmtN(a.ouro)}`);
    if (a.pocoes !== null) facts.push(`poções ${fmtN(a.pocoes)}`);
    if (a.revives !== null) facts.push(`revives ${fmtN(a.revives)}`);
    if (a.recompra) facts.push('estoque pela Recompra');
    const next = a.on && a.proximaEmSeg !== null ? ` · próxima volta em ${a.proximaEmSeg < 60 ? `${a.proximaEmSeg} s` : `${Math.round(a.proximaEmSeg / 60)} min`}` : '';
    const who = el('td', {}, el('div', { textContent: `${a.numero}. ${a.name}${a.off ? ' (desligada)' : ''}` }),
      el('div', { className: 'st', textContent: facts.join(' · ') || '' }),
      el('div', { className: 'st', textContent: `${a.status}${next}` }));
    return el('tr', {}, el('td', {}, sw), who);
  }));
  if (!planDraft) planDraft = structuredClone(pilot.plan);
  renderPlan();
}

function renderPlan() {
  const p = planDraft;
  const num = (row, key, ph = '') => {
    const i = el('input', { type: 'number', min: 0, step: key === 'nivel' ? 1 : 100, value: row[key] ?? '', placeholder: ph });
    i.addEventListener('input', () => { row[key] = i.value === '' ? undefined : Number(i.value); dirty(); });
    return el('td', {}, i);
  };
  const txt = (row, key, ph = '') => {
    const i = el('input', { value: row[key] ?? '', placeholder: ph });
    i.addEventListener('input', () => { row[key] = i.value; dirty(); });
    return el('td', {}, i);
  };
  $('p-rows').replaceChildren(...p.faixas.map((row, idx) => {
    const del = el('button', { className: 'ghost', textContent: '✕', title: 'Tirar a faixa' });
    del.addEventListener('click', () => { p.faixas.splice(idx, 1); dirty(); renderPlan(); });
    return el('tr', {}, num(row, 'nivel'), txt(row, 'area', 'ex.: Geodude'), num(row, 'pocoes'), num(row, 'revives'), num(row, 'ouroMinimo', 'opcional'), txt(row, 'recuo', 'opcional'), el('td', {}, del));
  }));
  $('p-pocao').value = p.pocao;
  $('p-revive').value = p.revive;
  fillSelect($('p-hp'), [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((v) => [v, `${v}% do HP`]), p.hpLimiar);
  for (const f of PLAN_FLAGS) $('p-' + f).checked = !!p[f];
}

function dirty() {
  $('p-saved').textContent = 'alterações não salvas';
}

async function setPilot(patch) {
  pilot = await api.invoke('pilot-set', patch);
  renderPilot();
}

async function loadPilot() {
  pilot = await api.invoke('pilot-get');
  renderPilot();
}

$('p-interval').addEventListener('change', () => setPilot({ intervalMin: Number($('p-interval').value) }));
$('p-add').addEventListener('click', () => {
  const last = planDraft.faixas[planDraft.faixas.length - 1];
  planDraft.faixas.push({ nivel: (last?.nivel || 0) + 10, area: '', pocoes: last?.pocoes || 0, revives: last?.revives || 0 });
  dirty();
  renderPlan();
});
$('p-reset').addEventListener('click', async () => {
  if (!confirm('Voltar o plano ao padrão do leveling-plan (rota Água / Squirtle)? Salve depois para valer.')) return;
  planDraft = await api.invoke('pilot-defaults');
  dirty();
  renderPlan();
});
$('p-pocao').addEventListener('input', () => { planDraft.pocao = $('p-pocao').value; dirty(); });
$('p-revive').addEventListener('input', () => { planDraft.revive = $('p-revive').value; dirty(); });
$('p-hp').addEventListener('change', () => { planDraft.hpLimiar = Number($('p-hp').value); dirty(); });
for (const f of PLAN_FLAGS) $('p-' + f).addEventListener('change', () => { planDraft[f] = $('p-' + f).checked; dirty(); });
$('p-save').addEventListener('click', async () => {
  const empty = planDraft.faixas.filter((r) => !String(r.area || '').trim()).length;
  if (empty && !confirm(`${empty} faixa(s) sem área serão descartadas. Salvar assim?`)) return;
  pilot = await api.invoke('pilot-set', { plan: planDraft });
  planDraft = structuredClone(pilot.plan);
  renderPilot();
  $('p-saved').textContent = 'plano salvo';
});

api.on('pilot-changed', loadPilot);
setInterval(() => { if (!document.hidden) loadPilot(); }, 15_000);
loadPilot();

// ---------- gerente IA ----------

// Claude vai pelo SDK oficial; o resto pela API compatível com OpenAI (o modelo você digita: o nome do modelo na sua conta).
const PRESETS = [
  { key: 'anthropic', label: 'Claude (Anthropic)', provider: 'anthropic', models: [['claude-opus-5-5', 'Claude Opus 5.5 — o mais capaz ($4/$20 por milhão de tokens)'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 — equilíbrio ($2/$10)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 — rápido e barato ($0,10/$0,50)']], keyHint: 'Chave do console.anthropic.com. Em branco: usa ANTHROPIC_API_KEY ou o login do "ant auth login" deste PC.' },
  { key: 'openai', label: 'OpenAI (GPT)', provider: 'openai', base: 'https://api.openai.com/v1', keyHint: 'Chave do platform.openai.com.' },
  { key: 'gemini', label: 'Google Gemini', provider: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', models: [['gemini-3.8-flash', 'Gemini 3.8 Flash — o Flash mais novo, bom com ferramentas'], ['gemini-3.1-pro-preview', 'Gemini 3.1 Pro (preview) — mais capaz, mais caro'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite — o mais barato'], ['gemini-flash-latest', 'Sempre o Flash mais recente']], keyHint: 'Chave do Google AI Studio (aistudio.google.com → Get API key).' },
  { key: 'openrouter', label: 'OpenRouter (vários modelos)', provider: 'openai', base: 'https://openrouter.ai/api/v1', keyHint: 'Chave do openrouter.ai; o modelo no formato "empresa/modelo".' },
  { key: 'groq', label: 'Groq', provider: 'openai', base: 'https://api.groq.com/openai/v1', keyHint: 'Chave do console.groq.com.' },
  { key: 'deepseek', label: 'DeepSeek', provider: 'openai', base: 'https://api.deepseek.com/v1', keyHint: 'Chave do platform.deepseek.com.' },
  { key: 'ollama', label: 'Ollama (local, grátis)', provider: 'openai', base: 'http://127.0.0.1:11434/v1', keyHint: 'Sem chave. Use um modelo com suporte a ferramentas (tools).' },
  { key: 'lmstudio', label: 'LM Studio (local, grátis)', provider: 'openai', base: 'http://127.0.0.1:1234/v1', keyHint: 'Sem chave. Ligue o servidor local do LM Studio e use um modelo com ferramentas.' },
  { key: 'custom', label: 'Outra (compatível com OpenAI)', provider: 'openai', base: '', keyHint: 'Qualquer serviço com /chat/completions e ferramentas (function calling).' },
];

let mgr = null;
let mgrPreset = 'anthropic';
let mgrDirty = false; // campos editados e não salvos: uma atualização do app não apaga

function renderManager(fromServer) {
  if (!mgr) return;
  if (fromServer && !mgrDirty) mgrPreset = mgr.preset;
  const preset = PRESETS.find((p) => p.key === mgrPreset) || PRESETS[0];
  $('m-on').setAttribute('aria-checked', String(mgr.on));
  fillSelect($('m-preset'), PRESETS.map((p) => [p.key, p.label]), preset.key);
  const claude = preset.provider === 'anthropic';
  $('m-base').hidden = $('m-base-label').hidden = claude;
  $('m-effort').hidden = $('m-effort-label').hidden = !claude;
  if (fromServer && !mgrDirty) {
    $('m-base').value = mgr.baseUrl || preset.base || '';
    $('m-model').value = mgr.model || '';
    $('m-effort').value = mgr.effort;
    $('m-instr').value = mgr.instructions;
    $('m-key').value = '';
  }
  $('m-models').replaceChildren(...(preset.models || []).map(([v, label]) => new Option(label, v)));
  $('m-model').placeholder = claude ? 'claude-opus-5-5' : 'o nome do modelo no provedor';
  $('m-key').placeholder = mgr.temChave ? '•••••• guardada (deixe em branco para manter)' : (preset.key === 'ollama' || preset.key === 'lmstudio' ? 'não precisa' : 'cole a chave');
  fillSelect($('m-interval'), [5, 10, 15, 30, 60, 120, 240, 480, 1440].map((m) => [m, m < 60 ? `${m} min` : m === 1440 ? '1 dia' : `${m / 60} h`]), mgr.intervalMin);
  fillSelect($('m-steps'), [4, 8, 12, 20, 30, 40].map((n) => [n, `até ${n}`]), mgr.maxSteps);
  $('m-hint').textContent = `${preset.keyHint}${mgr.chaveCifrada ? '\nA chave fica cifrada pelo Windows neste PC.' : ''}\nCada volta gasta tokens do provedor: menos passos e intervalos maiores custam menos. O piloto já faz a rotina sem custo.`;
  $('m-run').disabled = mgr.rodando;
  $('m-run').textContent = mgr.rodando ? 'Rodando…' : 'Rodar agora';
  $('m-state').textContent = mgr.rodando ? 'o gerente está trabalhando; acompanhe no registro'
    : mgr.on ? `ligado · próxima volta em ~${mgr.proximaEmMin} min` : 'desligado (o "Rodar agora" funciona mesmo assim)';
  const last = mgr.ultima;
  $('m-last').hidden = !last;
  if (last) {
    const when = new Date(last.at).toLocaleTimeString('pt-BR').slice(0, 5);
    const usage = last.usage ? ` · ${fmtN(last.usage.entrada)} tokens de entrada, ${fmtN(last.usage.saida)} de saída` : '';
    $('m-last').textContent = `Última volta (${when}${last.ok ? `, ${last.steps} passos, ${last.tools} ferramentas${usage}` : ''}):\n${last.summary}`;
  }
}

async function loadManager() {
  mgr = await api.invoke('manager-get');
  renderManager(true);
}

function managerPatch() {
  const preset = PRESETS.find((p) => p.key === mgrPreset) || PRESETS[0];
  const patch = {
    preset: preset.key, provider: preset.provider, model: $('m-model').value.trim(),
    baseUrl: preset.provider === 'openai' ? $('m-base').value.trim() : '',
    effort: $('m-effort').value, intervalMin: Number($('m-interval').value), maxSteps: Number($('m-steps').value),
    instructions: $('m-instr').value,
  };
  if ($('m-key').value.trim()) patch.key = $('m-key').value.trim();
  return patch;
}

async function saveManager(extra = {}) {
  mgr = await api.invoke('manager-set', { ...managerPatch(), ...extra });
  mgrDirty = false;
  renderManager(true);
}
for (const id of ['m-base', 'm-model', 'm-key', 'm-effort', 'm-interval', 'm-steps', 'm-instr']) {
  $(id).addEventListener('input', () => { mgrDirty = true; });
  $(id).addEventListener('change', () => { mgrDirty = true; });
}

$('m-preset').addEventListener('change', () => {
  mgrPreset = $('m-preset').value;
  const preset = PRESETS.find((p) => p.key === mgrPreset);
  $('m-base').value = preset.base || '';
  $('m-model').value = preset.models ? preset.models[0][0] : '';
  mgrDirty = true;
  renderManager(false);
});
$('m-on').addEventListener('click', () => {
  if (!mgr.on && !$('m-model').value.trim()) return alert('Escolha o modelo antes de ligar.');
  saveManager({ on: !mgr.on });
});
$('m-save').addEventListener('click', () => saveManager());
$('m-run').addEventListener('click', async () => {
  await saveManager();
  await api.invoke('manager-run');
  loadManager();
});
api.on('manager-changed', loadManager);
loadManager();
