'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { grid, columns, arrange } = require('../src/main/layout');
const { Store, normalizeRestock, MAX_STOCK, ULTRA_BALL } = require('../src/main/store');
const { readZip } = require('../src/main/zip');
const { compareVersions } = require('../src/main/hunt');

const AREA = { x: 0, y: 40, w: 1000, h: 600 };
const area = (rs) => rs.reduce((s, r) => s + r.w * r.h, 0);

test('layout: 1 ocupa tudo, 3 sem buraco, 4 em 2x2, colunas dividem a largura', () => {
  assert.deepEqual(grid(1, AREA, false, 4), [AREA]);
  assert.equal(area(grid(3, AREA, false, 0)), AREA.w * AREA.h);
  assert.equal(grid(3, AREA, false, 0)[2].w, AREA.w);
  assert.equal(area(grid(4, AREA, false, 0)), AREA.w * AREA.h);
  const s = grid(2, AREA, true, 0);
  assert.equal(s[0].w, AREA.w);
  assert.equal(s[1].y, 340);
  const c = columns(3, AREA, 0);
  assert.ok(Math.abs(c[2].x + c[2].w - AREA.w) < 1e-9);
});

test('layout: ampliada mostra só uma', () => {
  assert.deepEqual(arrange('focus', 3, 1, AREA, false, 4), [null, AREA, null]);
});

test('config: ampliar zera o zoom e voltar devolve', () => {
  const c = Store.normalize({});
  c.accounts.push(Store.newAccount(c));
  Store.setLayout(c, 'columns');
  c.zoom = 0.5;
  const id = c.accounts[1].id;
  Store.toggleFocus(c, id);
  assert.equal(c.layout, 'focus');
  assert.equal(c.zoom, 1);
  Store.toggleFocus(c, id);
  assert.equal(c.layout, 'columns');
  assert.equal(c.zoom, 0.5);
});

test('config: remover a ampliada volta para a grade; config velha carrega', () => {
  const c = Store.normalize({ accounts: [{ id: '6fda33fe-b867-4342-9331-6e953f252a08', name: 'Main' }], stacked: true });
  assert.equal(c.accounts[0].name, 'Main');
  assert.equal(c.accounts[0].restock.balls.id, ULTRA_BALL);
  assert.equal(c.reduceMotion, true);
  assert.equal(c.perf.fpsGrid, 12);
  Store.focus(c, c.accounts[0].id);
  c.accounts = [Store.newAccount(c)];
  Store.fixFocus(c);
  assert.equal(c.layout, 'grid');
  assert.equal(c.focused, null);
});

test('config: o que sobrou das lives some ao carregar', () => {
  const c = Store.normalize({
    accounts: [{ id: '6fda33fe-b867-4342-9331-6e953f252a08', name: 'Main', lives: { redeemTwitch: 'xp' } }],
    lives: { twitchSlots: 2 },
    perf: { fpsGrid: 8, livesQuality: 'min' },
  });
  assert.equal(c.lives, undefined);
  assert.equal(c.accounts[0].lives, undefined);
  assert.equal(c.perf.livesQuality, undefined);
  assert.equal(c.perf.fpsGrid, 8);
});

test('config: recompra fica nos limites', () => {
  const r = normalizeRestock({ balls: { keep: -5, below: 99999999999 } });
  assert.equal(r.balls.keep, 0);
  assert.equal(r.balls.below, MAX_STOCK);
});

test('zip: lê stored e deflate e ignora caminhos perigosos', () => {
  const entries = [['manifest.json', Buffer.from('{"a":1}'), 0], ['js/x.js', Buffer.from('console.log(1)'.repeat(50)), 8], ['../evil.js', Buffer.from('x'), 0]];
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data, method] of entries) {
    const body = method === 8 ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  const files = readZip(Buffer.concat([...locals, cd, eocd]));
  assert.equal(files.get('manifest.json').toString(), '{"a":1}');
  assert.equal(files.get('js/x.js').toString(), 'console.log(1)'.repeat(50));
  assert.equal(files.has('../evil.js'), false);
});

test('versões comparam por número', () => {
  assert.equal(compareVersions('1.0.19', '1.0.9'), 1);
  assert.equal(compareVersions('1.0.19', '1.0.19'), 0);
  assert.equal(compareVersions('1.1', '1.0.20'), 1);
});

test('pasta de dados: a do nome antigo vira a nova, com o conteúdo', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { dataDirIn, APP_NAME } = require('../src/main/paths');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pic-'));
  try {
    assert.equal(dataDirIn(root), path.join(root, APP_NAME)); // nada ainda: a nova
    fs.mkdirSync(path.join(root, 'PokeIdle Deck Leve'));
    fs.writeFileSync(path.join(root, 'PokeIdle Deck Leve', 'deck.json'), '{}');
    const dir = dataDirIn(root);
    assert.equal(dir, path.join(root, APP_NAME));
    assert.ok(fs.existsSync(path.join(dir, 'deck.json')));
    assert.ok(!fs.existsSync(path.join(root, 'PokeIdle Deck Leve')));
    assert.equal(dataDirIn(root, 'C:/x'), path.resolve('C:/x'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acesso de IA: token, origem, MCP e API HTTP', async () => {
  const { McpServer } = require('../src/main/control/mcp');
  const calls = [];
  const control = {
    cfg: { token: 'x'.repeat(32) },
    tools: [{ name: 'eco', title: 'Eco', description: 'devolve', level: null, input: { v: { type: 'string' } } }],
    call: async (name, args, client) => {
      calls.push([name, args, client]);
      if (name !== 'eco') throw Object.assign(new Error('desconhecida'), { unknownTool: true });
      if (args.v === 'erro') throw new Error('falhou');
      return { recebido: args.v };
    },
  };
  const server = new McpServer(control);
  const port = await server.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: `Bearer ${'x'.repeat(32)}`, 'Content-Type': 'application/json' };
  const rpc = (body, headers = auth) => fetch(`${base}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'Content-Type': 'application/json' })).status, 401);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { ...auth, Origin: 'https://site-malicioso.com' })).status, 403);
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'cli' } } });
    const session = init.headers.get('mcp-session-id');
    assert.equal((await init.json()).result.protocolVersion, '2025-03-26');
    assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const list = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    assert.deepEqual(list.result.tools[0].inputSchema.properties, { v: { type: 'string' } });
    const ok = await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'eco', arguments: { v: 'oi' } } }, { ...auth, 'Mcp-Session-Id': session })).json();
    assert.match(ok.result.content[0].text, /oi/);
    assert.equal(calls.at(-1)[2], 'cli', 'o registro sabe qual IA pediu');
    const bad = await (await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'eco', arguments: { v: 'erro' } } })).json();
    assert.equal(bad.result.isError, true);
    const unknown = await (await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nada' } })).json();
    assert.equal(unknown.error.code, -32602);
    const rest = await (await fetch(`${base}/api/ferramentas/eco`, { method: 'POST', headers: auth, body: '{"v":"rest"}' })).json();
    assert.deepEqual(rest, { ok: true, resultado: { recebido: 'rest' } });
  } finally {
    await server.close();
  }
});
