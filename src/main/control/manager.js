'use strict';
// O Gerente IA embutido: de tempos em tempos (ou quando você manda), o app chama uma IA de qualquer provedor,
// mostra o resumo das contas e deixa ela agir com as mesmas ferramentas do MCP, dentro das permissões de cada
// conta e com tudo no registro. Claude vai pelo SDK oficial da Anthropic; o resto (OpenAI, Gemini, OpenRouter,
// Groq, DeepSeek, Ollama, LM Studio…) pela API compatível com OpenAI (/chat/completions com ferramentas).

const { safeStorage } = require('electron');
const { TOOLS } = require('./tools');
const { INSTRUCTIONS, schemaOf } = require('./mcp');
const { normalizeManager } = require('../store');

const TICK = 30_000;
const RUN_TIMEOUT = 6 * 60_000;
const RESULT_MAX = 12_000;
// Fora do gerente: JavaScript cru e foto (caro em tokens); o resto respeita as permissões de cada conta.
const SKIP = new Set(['executar_js', 'foto_tela']);

const clip = (s, n = RESULT_MAX) => (s.length > n ? s.slice(0, n) + `\n[…cortado: ${s.length - n} caracteres]` : s);
const asText = (r) => clip(typeof r === 'string' ? r : JSON.stringify(r ?? null));

/** O esquema sem additionalProperties (alguns provedores compatíveis recusam a chave). */
function looseSchema(schema) {
  return JSON.parse(JSON.stringify(schema), (k, v) => (k === 'additionalProperties' ? undefined : v));
}

class Manager {
  constructor(control) {
    this.ctl = control;
    this.deck = control.deck;
    this.timer = null;
    this.running = null; // a volta em andamento
    this.nextAt = Date.now() + 5 * 60_000;
    this.last = null; // { at, ok, summary, steps, tools, usage }
  }

  get cfg() {
    return this.deck.config.manager;
  }

  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    if (!this.cfg.on || this.running || Date.now() < this.nextAt) return;
    this.runNow('agendada').catch(() => { });
  }

  // ---------- a chave ----------

  key() {
    const k = this.cfg.key;
    if (!k) return '';
    if (k.startsWith('enc:')) {
      try {
        return safeStorage.decryptString(Buffer.from(k.slice(4), 'base64'));
      } catch {
        return '';
      }
    }
    return k;
  }

  static seal(plain) {
    if (!plain) return '';
    try {
      if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(plain).toString('base64');
    } catch { }
    return plain;
  }

  // ---------- uma volta ----------

  runNow(why = 'manual') {
    if (this.running) return this.running;
    this.nextAt = Date.now() + this.cfg.intervalMin * 60_000;
    this.running = this.run(why)
      .catch((err) => {
        this.last = { at: Date.now(), ok: false, summary: `erro: ${err.message}`, steps: 0, tools: 0 };
        this.note(false, this.last.summary);
      })
      .finally(() => {
        this.running = null;
        this.changed();
      });
    this.changed();
    return this.running;
  }

  label() {
    const c = this.cfg;
    return `Gerente (${c.model || c.preset})`;
  }

  tools() {
    return TOOLS.filter((t) => !SKIP.has(t.name));
  }

  system() {
    const c = this.cfg;
    return [
      INSTRUCTIONS,
      '',
      `Você é o gerente automático das contas: o app te chama a cada ${c.intervalMin} min. O piloto automático do app já cuida da rotina (área por nível, estoque, passe, evolução); você cuida do que ele não cobre e dos problemas (conta travada, sem conexão, sem estoque, sem ouro, área errada, plano que não serve mais).`,
      'Seja econômico: confira o que precisa, aja só quando houver motivo, não repita o que o piloto acabou de fazer. Quando terminar, responda com um resumo curto (1 a 4 linhas) do que viu e fez, sem chamar mais ferramentas.',
      c.instructions ? `\nInstruções do jogador:\n${c.instructions}` : '',
    ].join('\n');
  }

  firstMessage(why) {
    const now = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const overview = { contas: this.ctl.accountsInfo(), piloto: this.ctl.pilot.info().accounts };
    return `Volta ${why} do gerente — ${now} (horário de Brasília).\nResumo das contas agora:\n${JSON.stringify(overview)}`;
  }

  async run(why) {
    const c = this.cfg;
    if (this.ctl.cfg.paused) throw new Error('a IA está pausada pelo jogador');
    if (!c.model) throw new Error('escolha o modelo do gerente');
    const started = Date.now();
    const state = { steps: 0, tools: 0, usage: { entrada: 0, saida: 0 } };
    const deadline = started + RUN_TIMEOUT;
    const exec = async (name, args) => {
      state.tools++;
      if (!this.tools().some((t) => t.name === name)) return { text: `ferramenta indisponível para o gerente: ${name}`, error: true };
      try {
        return { text: asText(await this.ctl.call(name, args, this.label())) };
      } catch (err) {
        return { text: err.message, error: true };
      }
    };
    const summary = c.provider === 'openai'
      ? await this.runOpenAi(why, exec, state, deadline)
      : await this.runAnthropic(why, exec, state, deadline);
    this.last = { at: Date.now(), ok: true, summary: summary || '(sem resumo)', steps: state.steps, tools: state.tools, usage: state.usage, ms: Date.now() - started };
    this.note(true, this.last.summary);
    return this.last;
  }

  async runAnthropic(why, exec, state, deadline) {
    const c = this.cfg;
    const { Anthropic } = require('@anthropic-ai/sdk');
    const key = this.key();
    // Sem chave: o SDK usa ANTHROPIC_API_KEY ou o login do `ant auth login` deste PC.
    const client = new Anthropic({ ...(key ? { apiKey: key } : {}), timeout: 120_000, maxRetries: 2 });
    const tools = this.tools().map((t) => ({ name: t.name, description: t.description, input_schema: schemaOf(t) }));
    const system = [{ type: 'text', text: this.system(), cache_control: { type: 'ephemeral' } }];
    const messages = [{ role: 'user', content: this.firstMessage(why) }];
    let text = '';
    while (state.steps < c.maxSteps && Date.now() < deadline) {
      state.steps++;
      const r = await client.messages.create({
        model: c.model,
        max_tokens: 8000,
        system,
        tools,
        messages,
        ...(c.effort ? { output_config: { effort: c.effort } } : {}),
      });
      state.usage.entrada += (r.usage?.input_tokens || 0) + (r.usage?.cache_read_input_tokens || 0) + (r.usage?.cache_creation_input_tokens || 0);
      state.usage.saida += r.usage?.output_tokens || 0;
      text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || text;
      if (r.stop_reason === 'refusal') return text || 'o modelo recusou continuar';
      if (r.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: r.content });
        continue;
      }
      const uses = r.content.filter((b) => b.type === 'tool_use');
      if (!uses.length) return text;
      if (r.stop_reason === 'max_tokens') return `${text}\n(parou: resposta grande demais)`.trim();
      messages.push({ role: 'assistant', content: r.content });
      const results = [];
      for (const u of uses) {
        const out = await exec(u.name, u.input);
        results.push({ type: 'tool_result', tool_use_id: u.id, content: out.text, ...(out.error ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
    }
    return `${text}\n(parou no limite de ${c.maxSteps} passos)`.trim();
  }

  async runOpenAi(why, exec, state, deadline) {
    const c = this.cfg;
    if (!c.baseUrl) throw new Error('falta o endereço da API (base URL) do provedor');
    const url = c.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const key = this.key();
    const tools = this.tools().map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: looseSchema(schemaOf(t)) } }));
    const messages = [{ role: 'system', content: this.system() }, { role: 'user', content: this.firstMessage(why) }];
    let text = '';
    while (state.steps < c.maxSteps && Date.now() < deadline) {
      state.steps++;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: c.model, messages, tools }),
        signal: AbortSignal.timeout(180_000),
      });
      let j = null;
      try { j = await res.json(); } catch { }
      if (!res.ok) throw new Error(`${res.status}: ${j?.error?.message || j?.message || res.statusText}`);
      state.usage.entrada += j?.usage?.prompt_tokens || 0;
      state.usage.saida += j?.usage?.completion_tokens || 0;
      const msg = j?.choices?.[0]?.message;
      if (!msg) throw new Error('o provedor respondeu sem mensagem');
      text = (typeof msg.content === 'string' ? msg.content.trim() : '') || text;
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!calls.length) return text;
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
      for (const call of calls) {
        let args = {};
        try { args = JSON.parse(call.function?.arguments || '{}') || {}; } catch {
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'argumentos inválidos (JSON)' });
          continue;
        }
        const out = await exec(call.function?.name, args);
        messages.push({ role: 'tool', tool_call_id: call.id, content: out.error ? `ERRO: ${out.text}` : out.text });
      }
    }
    return `${text}\n(parou no limite de ${c.maxSteps} passos)`.trim();
  }

  note(ok, text) {
    this.ctl.record({ client: this.label(), tool: { name: 'resumo', title: 'Resumo do gerente', level: null }, account: null, args: {}, ok, result: text, ms: 0 });
  }

  // ---------- janela ----------

  info() {
    const c = this.cfg;
    return {
      on: c.on, preset: c.preset, provider: c.provider, baseUrl: c.baseUrl, model: c.model, effort: c.effort,
      intervalMin: c.intervalMin, maxSteps: c.maxSteps, instructions: c.instructions,
      temChave: !!c.key, chaveCifrada: c.key.startsWith('enc:'),
      rodando: !!this.running,
      proximaEmMin: c.on ? Math.max(0, Math.round((this.nextAt - Date.now()) / 60_000)) : null,
      ultima: this.last,
    };
  }

  set(patch) {
    const c = this.deck.config;
    const next = { ...c.manager };
    for (const k of ['on', 'preset', 'provider', 'baseUrl', 'model', 'effort', 'intervalMin', 'maxSteps', 'instructions']) if (patch[k] !== undefined) next[k] = patch[k];
    if (typeof patch.key === 'string') next.key = Manager.seal(patch.key.trim());
    const wasOn = c.manager.on;
    c.manager = normalizeManager(next);
    if (c.manager.on && !wasOn) this.nextAt = Date.now() + 60_000;
    this.deck.store.save();
    this.changed();
    return this.info();
  }

  changed() {
    this.deck.modules.windows?.broadcast('ia.html', 'manager-changed', null);
    this.deck.scheduleRefresh?.();
  }
}

module.exports = { Manager, looseSchema };
