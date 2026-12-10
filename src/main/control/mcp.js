'use strict';
// O servidor local do acesso de IA, em 127.0.0.1:
//   POST /mcp                      → MCP (Streamable HTTP, respostas JSON): Claude Code, Cursor, Gemini CLI, Codex…
//   GET  /api/ferramentas          → lista das ferramentas (para scripts, n8n, qualquer IA com "function calling")
//   POST /api/ferramentas/<nome>   → roda uma ferramenta; corpo = os argumentos em JSON
// Tudo pede o token do app (cabeçalho "Authorization: Bearer <token>" ou ?token=).

const http = require('http');
const crypto = require('crypto');

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 1_000_000;
const VERSION = require('../../../package.json').version;

const INSTRUCTIONS = [
  'Você controla até 4 contas do jogo PokeIdle (pokeidle.io) abertas no app PokeIdle Control.',
  'Comece por listar_contas e estado_jogo (o estado de todas as contas direto do jogo).',
  'Para o jogo, prefira os atalhos: trocar_area, ir_centro, curar, comprar, evoluir, trocar_ativo, resgatar_passe, automacao. Eles falam com o jogo pelo socket da conta, funcionam com o ULTRA ligado e dizem se o jogo aceitou.',
  'O app tem um piloto automático por conta (piloto_automatico) que segue um plano de leveling; veja o que ele está fazendo antes de mexer na mesma conta.',
  'Para o que os atalhos não cobrem, use a tela como uma pessoa: ler_tela (pega os números @e…), depois clicar/preencher/tecla; cada ação diz o que mudou.',
  'Conta em modo ULTRA mostra só a caixa do ULTRA: para usar a tela, desligue com modo_ultra e ligue de novo ao terminar (economiza CPU).',
  'Nunca clique em "Desistir do Combate" (perde XP): para sair da caça use "Ir para o Centro Pokémon".',
  'Respeite as permissões de cada conta; se a IA estiver pausada, só leitura.',
].join('\n');

/** O formato de entrada no padrão JSON Schema (o mesmo para MCP e para a API HTTP). */
function schemaOf(tool) {
  return { type: 'object', properties: tool.input, required: tool.required || [], additionalProperties: false };
}

const send = (res, status, body, headers = {}) => {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
};

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** O resultado de uma ferramenta no formato MCP: texto (e imagem, na foto). */
function toContent(result) {
  if (result && typeof result === 'object' && result.image) {
    return [{ type: 'image', data: result.image.data, mimeType: result.image.mimeType }, { type: 'text', text: String(result.data || '') }];
  }
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? null, null, 1);
  return [{ type: 'text', text }];
}

class McpServer {
  constructor(control) {
    this.control = control;
    this.http = null;
    this.sessions = new Map(); // Mcp-Session-Id → nome do cliente (para o registro dizer quem fez)
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res).catch((err) => {
        console.error('[ia] erro no servidor:', err);
        if (!res.headersSent) send(res, 500, { erro: 'erro interno' });
      }));
      server.keepAliveTimeout = 5000;
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        server.on('error', (err) => console.error('[ia] servidor:', err.message));
        this.http = server;
        resolve(server.address().port);
      });
    });
  }

  close() {
    const server = this.http;
    this.http = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  /** Só aceita quem fala com 127.0.0.1/localhost (contra DNS rebinding) e não vem de uma página da web. */
  allowedOrigin(req) {
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) return false;
    const origin = req.headers.origin;
    return !origin || origin === 'null' || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
  }

  authorized(req, url) {
    const auth = String(req.headers.authorization || '');
    const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : url.searchParams.get('token');
    return sameToken(token, this.control.cfg.token);
  }

  readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('corpo grande demais'), { status: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!this.allowedOrigin(req)) return send(res, 403, { erro: 'origem não permitida' });
    if (url.pathname === '/' && req.method === 'GET') return send(res, 200, { app: 'PokeIdle Control', mcp: '/mcp', api: '/api/ferramentas' });
    if (!this.authorized(req, url)) return send(res, 401, { erro: 'token ausente ou errado (veja a janela IA do app)' }, { 'WWW-Authenticate': 'Bearer' });

    if (url.pathname === '/mcp') {
      if (req.method === 'DELETE') {
        this.sessions.delete(req.headers['mcp-session-id']);
        return send(res, 200, undefined);
      }
      if (req.method !== 'POST') return send(res, 405, { erro: 'use POST (sem fluxo SSE)' }, { Allow: 'POST, DELETE' });
      return this.mcp(req, res);
    }
    if (url.pathname === '/api/ferramentas' && req.method === 'GET') {
      return send(res, 200, this.control.tools.map((t) => ({ nome: t.name, titulo: t.title, descricao: t.description, permissao: t.level, parametros: schemaOf(t) })));
    }
    const m = /^\/api\/ferramentas\/([a-z_]+)$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      let args = {};
      try {
        const body = await this.readBody(req);
        args = body.trim() ? JSON.parse(body) : {};
      } catch (err) {
        return send(res, err.status || 400, { ok: false, erro: err.status ? err.message : 'JSON inválido' });
      }
      try {
        const result = await this.control.call(m[1], args, String(req.headers['x-cliente'] || 'API').slice(0, 40));
        if (result && typeof result === 'object' && result.image) return send(res, 200, { ok: true, resultado: result.data, imagem: result.image });
        return send(res, 200, { ok: true, resultado: result });
      } catch (err) {
        return send(res, err.unknownTool ? 404 : 200, { ok: false, erro: err.message });
      }
    }
    return send(res, 404, { erro: 'caminho desconhecido' });
  }

  async mcp(req, res) {
    let msg;
    try {
      msg = JSON.parse(await this.readBody(req));
    } catch (err) {
      return send(res, err.status || 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } });
    }
    const session = String(req.headers['mcp-session-id'] || '');
    const batch = Array.isArray(msg);
    const list = batch ? msg : [msg];
    const headers = {};
    const replies = [];
    for (const m of list) {
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
        if (m && m.id !== undefined && m.method === undefined) continue; // resposta do cliente: nada a fazer
        replies.push({ jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'pedido inválido' } });
        continue;
      }
      if (m.id === undefined) continue; // notificação (ex.: notifications/initialized)
      const reply = await this.rpc(m, session, headers);
      replies.push(reply);
    }
    if (!replies.length) {
      res.writeHead(202, headers);
      return res.end();
    }
    return send(res, 200, batch ? replies : replies[0], headers);
  }

  async rpc(m, session, headers) {
    const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    switch (m.method) {
      case 'initialize': {
        const want = m.params?.protocolVersion;
        const id = crypto.randomUUID();
        this.sessions.set(id, String(m.params?.clientInfo?.name || 'IA').slice(0, 40));
        if (this.sessions.size > 100) this.sessions.delete(this.sessions.keys().next().value);
        headers['Mcp-Session-Id'] = id;
        return ok({
          protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'pokeidle-control', title: 'PokeIdle Control', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: this.control.tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: schemaOf(t) })) });
      case 'tools/call': {
        const name = m.params?.name;
        const client = this.sessions.get(session) || 'IA';
        try {
          const result = await this.control.call(name, m.params?.arguments || {}, client);
          return ok({ content: toContent(result) });
        } catch (err) {
          if (err.unknownTool) return fail(-32602, err.message);
          return ok({ content: [{ type: 'text', text: `Erro: ${err.message}` }], isError: true });
        }
      }
      case 'resources/list':
        return ok({ resources: [] });
      case 'prompts/list':
        return ok({ prompts: [] });
      default:
        return fail(-32601, `método não suportado: ${m.method}`);
    }
  }
}

module.exports = { McpServer, toContent, schemaOf, INSTRUCTIONS };
