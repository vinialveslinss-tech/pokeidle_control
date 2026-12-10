'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { GoogleLogin, isGoogleStart, browserCandidates, parseLevelDbLog, readOriginStorage, sessionIn } = require('../src/main/googleLogin');

// ---------- um .log de LevelDB igual ao do Chrome ----------

const varint = (n) => {
  const out = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
};
/** ops: [[chave, valor|null]] → WriteBatch */
function batch(ops, seq = 1) {
  const head = Buffer.alloc(12);
  head.writeBigUInt64LE(BigInt(seq), 0);
  head.writeUInt32LE(ops.length, 8);
  const parts = [head];
  for (const [k, v] of ops) {
    parts.push(Buffer.from([v == null ? 0 : 1]), varint(k.length), k);
    if (v != null) parts.push(varint(v.length), v);
  }
  return Buffer.concat(parts);
}
/** Registros do log (cabeçalho de 7 bytes), quebrando entre blocos de 32 KB como o LevelDB faz. */
function logFile(batches) {
  const out = [];
  let size = 0;
  const push = (b) => {
    out.push(b);
    size += b.length;
  };
  for (const data of batches) {
    let rest = data;
    let first = true;
    do {
      const left = 32768 - (size % 32768);
      if (left < 7) {
        push(Buffer.alloc(left));
        continue;
      }
      const n = Math.min(rest.length, left - 7);
      const last = n === rest.length;
      const type = first && last ? 1 : first ? 2 : last ? 4 : 3;
      const h = Buffer.alloc(7);
      h.writeUInt16LE(n, 4);
      h[6] = type;
      push(Buffer.concat([h, rest.subarray(0, n)]));
      rest = rest.subarray(n);
      first = false;
    } while (rest.length);
  }
  return Buffer.concat(out);
}
const lsKey = (origin, key) => Buffer.concat([Buffer.from(`_${origin}\x00`, 'latin1'), Buffer.from([1]), Buffer.from(key, 'latin1')]);
const lat = (v) => Buffer.concat([Buffer.from([1]), Buffer.from(v, 'latin1')]);
const u16 = (v) => Buffer.concat([Buffer.from([0]), Buffer.from(v, 'utf16le')]);

function tmpProfile() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pokeidle-login-'));
}
function writeStorage(profile, batches, name = '000003.log') {
  const dir = path.join(profile, 'Default', 'Local Storage', 'leveldb');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), logFile(batches));
}

const SESSAO = JSON.stringify({ nick: 'Ash', token: 'tok-123' });

test('reconhece a ida ao Google do jogo', () => {
  assert.equal(isGoogleStart('https://pokeidle.io/auth/google?d=abc&ida=xyz'), true);
  assert.equal(isGoogleStart('https://pokeidle.io/auth/google'), true);
  assert.equal(isGoogleStart('https://pokeidle.io/auth/discord?ida=x'), false);
  assert.equal(isGoogleStart('https://pokeidle.io/auth/google/callback?code=1'), false);
  assert.equal(isGoogleStart('http://pokeidle.io/auth/google'), false);
  assert.equal(isGoogleStart('https://evil.example/auth/google'), false);
  assert.equal(isGoogleStart('nada'), false);
});

test('procura Chrome, depois Edge e Brave no Windows', () => {
  const list = browserCandidates({ ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\LA' }, 'win32');
  assert.equal(list[0], 'C:\\PF\\Google\\Chrome\\Application\\chrome.exe');
  assert.ok(list.indexOf('C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe') > list.indexOf('C:\\LA\\Google\\Chrome\\Application\\chrome.exe'));
  assert.ok(list.at(-1).endsWith('brave.exe'));
});

test('lê o log do LevelDB, inclusive registro partido entre blocos', () => {
  const big = 'x'.repeat(40000);
  const buf = logFile([
    batch([[Buffer.from('VERSION'), Buffer.from('1')]]),
    batch([[Buffer.from('a'), Buffer.from(big)], [Buffer.from('b'), null]], 2),
    batch([[Buffer.from('c'), Buffer.from('3')]], 4),
  ]);
  assert.ok(buf.length > 32768);
  const e = parseLevelDbLog(buf);
  assert.deepEqual(e.map((x) => [x.key.toString(), x.value ? x.value.length : null]), [['VERSION', 1], ['a', 40000], ['b', null], ['c', 1]]);
  // Arquivo cortado no meio (o Chrome ainda escrevendo): lê o que dá, sem quebrar.
  assert.deepEqual(parseLevelDbLog(buf.subarray(0, 40000)).map((x) => x.key.toString()), ['VERSION']);
  assert.deepEqual(parseLevelDbLog(Buffer.alloc(100)), []);
});

test('localStorage do pokeidle.io no perfil: só a origem certa, a última escrita, apagados somem', () => {
  const p = tmpProfile();
  writeStorage(p, [
    batch([[lsKey('https://pokeidle.io', 'cfg-night'), lat('0')], [lsKey('https://evil.example', 'sessao'), lat('{"token":"x"}')]]),
    batch([[lsKey('https://pokeidle.io', 'nick'), u16('Mistý')], [lsKey('https://pokeidle.io', 'apagar'), lat('1')]], 3),
    batch([[lsKey('https://pokeidle.io', 'apagar'), null], [lsKey('https://pokeidle.io', 'cfg-night'), lat('1')]], 5),
  ]);
  const m = readOriginStorage(p);
  assert.deepEqual([...m.entries()].sort(), [['cfg-night', '1'], ['nick', 'Mistý']]);
  assert.equal(sessionIn(p), null);
  writeStorage(p, [batch([[lsKey('https://pokeidle.io', 'sessao'), lat(SESSAO)], [lsKey('https://pokeidle.io', 'id-dispositivo'), lat('dev-1')]], 9)], '000005.log');
  assert.deepEqual(sessionIn(p), { sessao: SESSAO, 'id-dispositivo': 'dev-1', nick: 'Mistý' });
  fs.rmSync(p, { recursive: true, force: true });
});

/** Navegador falso: "abrir" cria o lockfile do perfil; "fechar" apaga. Cada conta usa <raiz>/<id>. */
function makeLogin(root, extra = {}) {
  const notes = [];
  const told = [];
  const applied = [];
  const spawned = [];
  const lockOf = (id) => path.join(root, id, 'lockfile');
  const login = new GoogleLogin({
    profileOf: (id) => path.join(root, id),
    settleMs: 10,
    findBrowser: () => 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    spawn: (exe, args) => {
      spawned.push({ exe, args });
      const dir = args.find((a) => a.startsWith('--user-data-dir=')).slice(16);
      fs.writeFileSync(path.join(dir, 'lockfile'), '');
      fs.writeFileSync(path.join(dir, 'Local State'), '{}');
      return { unref() { } };
    },
    close: async (profile) => fs.rmSync(path.join(profile, 'lockfile'), { force: true }),
    note: (id, text) => notes.push([id, text]),
    tell: (id, text) => told.push([id, text]),
    apply: async (id, data) => (applied.push({ id, data }), true),
    ...extra,
  });
  return { login, notes, told, applied, spawned, lockOf };
}

test('login completo: abre o Chrome comum, acha a sessão, fecha e entrega à conta', async () => {
  const root = tmpProfile();
  const p = path.join(root, 'c1');
  // Sessão velha de outra vez: não pode ser usada.
  writeStorage(p, [batch([[lsKey('https://pokeidle.io', 'sessao'), lat(JSON.stringify({ nick: 'velho', token: 'velho' }))]])]);
  const { login, notes, told, applied, spawned, lockOf } = makeLogin(root);
  assert.equal(await login.start('c1'), true);
  assert.equal(spawned.length, 1);
  const args = spawned[0].args;
  assert.ok(args.includes(`--user-data-dir=${p}`));
  assert.equal(args.at(-1), 'https://pokeidle.io/app');
  assert.ok(!args.some((a) => /remote-debugging|automation/.test(a)), 'nada que o Google perceba');
  assert.equal(fs.existsSync(path.join(p, 'Default', 'Local Storage')), false, 'apagou a sessão velha');
  assert.match(notes[0][1], /Chrome que abriu/);
  assert.match(told[0][1], /clique em "Login com Google"/);
  assert.match(told[0][1], /só dela/, 'primeira vez da conta: avisa que o Google vai pedir e-mail e senha');

  await login.poll(login.flow); // ainda sem login
  assert.equal(applied.length, 0);
  writeStorage(p, [batch([[lsKey('https://pokeidle.io', 'id-dispositivo'), lat('dev-9')], [lsKey('https://pokeidle.io', 'sessao'), lat(SESSAO)], [lsKey('https://pokeidle.io', 'nick'), lat('Ash')]])]);
  await login.poll(login.flow);
  assert.deepEqual(applied, [{ id: 'c1', data: { sessao: SESSAO, 'id-dispositivo': 'dev-9', nick: 'Ash' } }]);
  assert.equal(fs.existsSync(lockOf('c1')), false, 'fechou o navegador');
  assert.equal(fs.existsSync(path.join(p, 'Default', 'Local Storage')), false, 'não deixa a sessão no perfil');
  assert.match(notes.at(-1)[1], /concluído/);
  assert.equal(login.flow, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('navegador fechado sem login, sem navegador instalado, outra conta pedindo login', async () => {
  const p = tmpProfile();
  const a = makeLogin(p);
  await a.login.start('c1');
  await a.login.poll(a.login.flow);
  fs.rmSync(a.lockOf('c1'));
  await a.login.poll(a.login.flow);
  assert.match(a.notes.at(-1)[1], /cancelado/);
  assert.equal(a.login.flow, null);

  const none = makeLogin(p, { findBrowser: () => null });
  assert.equal(await none.login.start('c3'), false);
  assert.match(none.notes[0][1], /instale o Chrome ou o Edge/);

  const b = makeLogin(p);
  await b.login.start('c1');
  await b.login.start('c2');
  assert.ok(b.notes.some(([id, t]) => id === 'c1' && /outra conta/.test(t)));
  assert.equal(b.login.flow.id, 'c2');
  assert.equal(b.spawned.length, 2);
  await b.login.stop();
  assert.equal(b.login.flow, null);
  fs.rmSync(p, { recursive: true, force: true });
});

test('cada conta tem o próprio navegador de login, e dá para esquecer o Google de uma conta', async () => {
  const root = tmpProfile();
  const { login, spawned, told } = makeLogin(root);
  await login.start('c1');
  await login.stop();
  await login.start('c2');
  await login.stop();
  const dirs = spawned.map((s) => s.args.find((a) => a.startsWith('--user-data-dir=')).slice(16));
  assert.deepEqual(dirs, [path.join(root, 'c1'), path.join(root, 'c2')]);
  await login.start('c1'); // segunda vez da c1: o perfil dela já existe
  assert.match(told.at(-1)[1], /Esquecer o Google desta conta/);
  await login.stop();
  assert.equal(login.has('c1'), true);
  assert.equal(await login.forget('c1'), true);
  assert.equal(login.has('c1'), false);
  assert.equal(login.has('c2'), true, 'esquecer uma conta não mexe na outra');
  assert.throws(() => login.profileOf('../fora'), /conta inválida/);
  fs.rmSync(root, { recursive: true, force: true });
});
