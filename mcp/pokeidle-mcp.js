#!/usr/bin/env node
'use strict';
// Ponte MCP por stdio para o PokeIdle Control: para IAs que só abrem servidores MCP como programa
// (Claude Desktop, LM Studio, Cursor, Gemini CLI, Codex…). Repassa cada mensagem para o app, que precisa
// estar aberto com o acesso de IA ligado. Acha o endereço e o token sozinha no arquivo controle.json da pasta
// de dados do app; para outra pasta: --dados "<pasta>" ou a variável POKEIDLE_DADOS.
//
// Uso na configuração da IA:  { "command": "node", "args": ["<caminho>/mcp/pokeidle-mcp.js"] }

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

function dataDir() {
  const i = process.argv.indexOf('--dados');
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  if (process.env.POKEIDLE_DADOS) return process.env.POKEIDLE_DADOS;
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'PokeIdle Control');
}

function target() {
  const file = path.join(dataDir(), 'controle.json');
  let info;
  try {
    info = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`não achei ${file}: abra o PokeIdle Control pelo menos uma vez`);
  }
  if (!info.url || !info.token) throw new Error('o acesso de IA está desligado no PokeIdle Control (janela IA → ligar)');
  return info;
}

let session = null;

function post(body) {
  return new Promise((resolve, reject) => {
    let info;
    try {
      info = target();
    } catch (err) {
      return reject(err);
    }
    const url = new URL(info.url);
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${info.token}`, 'Content-Length': Buffer.byteLength(body) };
    if (session) headers['Mcp-Session-Id'] = session;
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers, timeout: 90_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.headers['mcp-session-id']) session = res.headers['mcp-session-id'];
        resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => req.destroy(new Error('o app não respondeu a tempo')));
    req.on('error', (err) => reject(err.code === 'ECONNREFUSED' ? new Error('o PokeIdle Control não está aberto (ou o acesso de IA está desligado)') : err));
    req.end(body);
  });
}

function write(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function forward(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } });
  }
  const ids = (Array.isArray(msg) ? msg : [msg]).filter((m) => m && m.id !== undefined && m.method).map((m) => m.id);
  try {
    const { status, text } = await post(line);
    if (status === 202 || !text.trim()) return;
    if (status !== 200) throw new Error(`o app respondeu ${status}: ${text.slice(0, 200)}`);
    write(JSON.parse(text));
  } catch (err) {
    for (const id of ids) write({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
  }
}

// Uma mensagem por linha (o padrão do MCP por stdio); respostas na ordem em que chegam.
let buffer = '';
let chain = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) chain = chain.then(() => forward(line));
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
