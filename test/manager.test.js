'use strict';
// O Gerente IA nos dois caminhos (SDK da Anthropic e API compatível com OpenAI), contra servidores de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

function mock(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : null;
      seen.push({ url: req.url, headers: req.headers, body: json });
      const out = handler(json, seen.length);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

function fakeControl(manager) {
  const calls = [];
  const notes = [];
  const ctl = {
    cfg: { paused: false },
    deck: { config: { manager }, store: { save() { } }, modules: {} },
    accountsInfo: () => [{ numero: 1, nome: 'Conta 1', login: 'conectada' }],
    pilot: { info: () => ({ accounts: [{ name: 'Conta 1', on: true, status: 'ok' }] }) },
    call: async (name, args, client) => { calls.push({ name, args, client }); return { nivel: 12, ouro: 1000 }; },
    record: (e) => notes.push(e),
  };
  return { ctl, calls, notes };
}

const base = (over) => ({ on: false, preset: 'x', provider: 'openai', baseUrl: '', model: 'modelo-teste', key: 'k-123', effort: 'low', intervalMin: 60, maxSteps: 6, instructions: 'priorize a Conta 1', ...over });

test('gerente: API compatível com OpenAI roda as ferramentas e devolve o resumo', async () => {
  const { Manager } = require('../src/main/control/manager');
  const m = await mock((body, n) => (n === 1
    ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'estado_jogo', arguments: '{"conta":"1"}' } }, { id: 'c2', type: 'function', function: { name: 'executar_js', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }
    : { choices: [{ message: { role: 'assistant', content: 'Conta 1 ok, nada a fazer.' } }], usage: { prompt_tokens: 120, completion_tokens: 8 } }));
  try {
    const { ctl, calls } = fakeControl(base({ baseUrl: m.url + '/v1/' }));
    const mgr = new Manager(ctl);
    const last = await mgr.run('manual');
    assert.equal(last.summary, 'Conta 1 ok, nada a fazer.');
    assert.equal(last.usage.entrada, 220);
    assert.deepEqual(calls.map((c) => c.name), ['estado_jogo'], 'executar_js fica fora do gerente');
    assert.equal(calls[0].client, 'Gerente (modelo-teste)');
    assert.equal(m.seen[0].url, '/v1/chat/completions');
    assert.equal(m.seen[0].headers.authorization, 'Bearer k-123');
    const first = m.seen[0].body;
    assert.match(first.messages[0].content, /priorize a Conta 1/);
    assert.ok(first.tools.some((t) => t.function.name === 'trocar_area'));
    assert.ok(!first.tools.some((t) => t.function.name === 'executar_js'));
    assert.ok(!JSON.stringify(first.tools).includes('additionalProperties'));
    const second = m.seen[1].body.messages;
    assert.equal(second.at(-2).role, 'tool');
    assert.match(second.at(-2).content, /"nivel":12/);
    assert.match(second.at(-1).content, /ERRO: ferramenta indisponível/);
  } finally {
    m.server.close();
  }
});

test('gerente: Claude pelo SDK oficial (laço de ferramentas, esforço, cache do sistema)', async () => {
  const { Manager } = require('../src/main/control/manager');
  const msg = (content, stop) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 5 } });
  const m = await mock((body, n) => (n === 1
    ? msg([{ type: 'text', text: 'Vou olhar.' }, { type: 'tool_use', id: 'tu_1', name: 'estado_jogo', input: { conta: '1' } }], 'tool_use')
    : msg([{ type: 'text', text: 'Tudo certo nas contas.' }], 'end_turn')));
  const old = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = m.url;
  try {
    const { ctl, calls } = fakeControl(base({ provider: 'anthropic', model: 'claude-opus-5-5', key: 'sk-test' }));
    const last = await new Manager(ctl).run('manual');
    assert.equal(last.summary, 'Tudo certo nas contas.');
    assert.equal(last.steps, 2);
    assert.deepEqual(calls.map((c) => c.name), ['estado_jogo']);
    const [a, b] = m.seen;
    assert.equal(a.url, '/v1/messages');
    assert.equal(a.headers.authorization, 'Bearer sk-test');
    assert.equal(a.body.model, 'claude-opus-5-5');
    assert.deepEqual(a.body.output_config, { effort: 'low' });
    assert.equal(a.body.system[0].cache_control.type, 'ephemeral');
    assert.ok(a.body.tools.some((t) => t.name === 'ir_centro' && t.input_schema.type === 'object'));
    const result = b.body.messages.at(-1).content[0];
    assert.equal(result.type, 'tool_result');
    assert.equal(result.tool_use_id, 'tu_1');
    assert.equal(b.body.messages.at(-2).role, 'assistant');
  } finally {
    if (old === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = old;
    m.server.close();
  }
});

test('gerente: pausado não roda; sem modelo não roda', async () => {
  const { Manager } = require('../src/main/control/manager');
  const { ctl } = fakeControl(base({ baseUrl: 'http://127.0.0.1:9/v1' }));
  ctl.cfg.paused = true;
  await assert.rejects(new Manager(ctl).run('manual'), /pausada/);
  ctl.cfg.paused = false;
  ctl.deck.config.manager.model = '';
  await assert.rejects(new Manager(ctl).run('manual'), /modelo/);
});
