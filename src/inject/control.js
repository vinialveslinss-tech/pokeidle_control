// Olhos e mãos da IA dentro da página da conta, no mesmo desenho do navegador do Orca: um "retrato" com os
// controles visíveis numerados (@e1, @e2…), e clicar/preencher/tecla/rolar/esperar por esses números.
// Não roda nada sozinho (sem timers nem observadores): só trabalha quando o app pede.
(() => {
  if (window.top !== window || window.__deckControl) return;

  const MAX_LINES = 250;
  const MAX_TEXT = 8000;
  const SETTLE_MS = 400;

  // Números estáveis: o mesmo elemento mantém o número entre retratos; o mapa número → elemento é o do
  // último retrato (WeakRef, para não segurar elementos que o jogo já jogou fora).
  const idOf = new WeakMap();
  let byRef = new Map();
  let next = 1;

  const SELECTOR = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary', '[onclick]', '[contenteditable=""]', '[contenteditable=true]',
    '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=checkbox]', '[role=switch]', '[role=option]', '[role=radio]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const clean = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

  function visible(el) {
    if (!el.isConnected || !el.getClientRects().length) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
  }

  function labelOf(el) {
    const img = el.querySelector?.('img[alt]');
    return clean(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.value || el.getAttribute('placeholder') || img?.alt || '');
  }

  function roleOf(el) {
    const role = el.getAttribute('role');
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return t === 'checkbox' || t === 'radio' ? t : t === 'button' || t === 'submit' ? 'button' : `campo:${t}`;
    }
    if (tag === 'select') return 'lista';
    if (tag === 'textarea' || el.isContentEditable) return 'campo:texto';
    if (tag === 'button' || tag === 'summary') return 'botao';
    return 'clicavel';
  }

  /** Os controles visíveis: os que o HTML diz que são, mais os de cursor de mãozinha (o jogo usa muitos). */
  function collect(root) {
    const found = new Set();
    for (const el of root.querySelectorAll(SELECTOR)) found.add(el);
    // Cursor é herdado: fica só o de fora (o filho de um clicável já está coberto por ele).
    for (const el of root.querySelectorAll('div,span,li,img,td,p,label,i,svg')) {
      if (found.has(el)) continue;
      const parent = el.parentElement;
      if (getComputedStyle(el).cursor === 'pointer' && (!parent || getComputedStyle(parent).cursor !== 'pointer')) found.add(el);
    }
    const out = [];
    for (const el of found) {
      if (!visible(el)) continue;
      // Um controle dentro de outro já listado (o ícone dentro do botão) não ganha número próprio.
      if (el.parentElement && el.parentElement.closest(SELECTOR) && found.has(el.parentElement.closest(SELECTOR)) && !el.matches('input,select,textarea')) continue;
      out.push(el);
    }
    out.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return out;
  }

  function refOf(el) {
    let id = idOf.get(el);
    if (!id) {
      id = 'e' + next++;
      idOf.set(el, id);
    }
    return id;
  }

  function lineOf(el, ref, ctx) {
    const role = roleOf(el);
    let line = `@${ref} ${role} "${labelOf(el)}"`;
    if (role.startsWith('campo:') || role === 'lista') {
      const v = role === 'lista' ? el.selectedOptions?.[0]?.text : el.value;
      if (v) line += ` = "${clean(v, 60)}"`;
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') line += el.checked || el.getAttribute('aria-checked') === 'true' ? ' [marcado]' : ' [desmarcado]';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' [desativado]';
    if (ctx) line += `  (em: ${ctx})`;
    return line;
  }

  /** O retrato: uma linha por controle. Rótulos repetidos ("Comprar") ganham o texto do bloco onde estão. */
  function snapshot(opts = {}) {
    let root = document.body;
    if (opts.seletor) {
      root = document.querySelector(opts.seletor);
      if (!root) throw new Error(`nada na página com o seletor ${opts.seletor}`);
    }
    const els = collect(root);
    const count = new Map();
    for (const el of els) count.set(labelOf(el), (count.get(labelOf(el)) || 0) + 1);
    byRef = new Map();
    const lines = [];
    for (const el of els.slice(0, MAX_LINES)) {
      const ref = refOf(el);
      byRef.set(ref, new WeakRef(el));
      let ctx = '';
      if (count.get(labelOf(el)) > 1 || !labelOf(el)) {
        const box = el.closest('li,tr,article,section,[class*=card],[class*=item],[class*=linha],[class*=row],[class*=slot]') || el.parentElement;
        ctx = clean(box?.innerText || '', 60);
      }
      lines.push(lineOf(el, ref, ctx));
    }
    return { lines, total: els.length, truncated: els.length > MAX_LINES };
  }

  function element(target) {
    if (target && target.ref) {
      const ref = String(target.ref).replace(/^@/, '');
      const el = byRef.get(ref)?.deref();
      if (!el || !el.isConnected) throw new Error(`o controle @${ref} não está mais na tela; tire um retrato novo (ler_tela)`);
      return el;
    }
    if (target && target.seletor) {
      const el = document.querySelector(target.seletor);
      if (!el) throw new Error(`nada na página com o seletor ${target.seletor}`);
      return el;
    }
    if (target && target.texto) {
      const want = clean(target.texto).toLowerCase();
      const els = collect(document.body);
      let hits = els.filter((el) => labelOf(el).toLowerCase() === want);
      if (!hits.length) hits = els.filter((el) => labelOf(el).toLowerCase().includes(want));
      if (!hits.length) throw new Error(`nenhum controle visível com o texto "${target.texto}"`);
      if (hits.length > 1) {
        const opts = hits.slice(0, 8).map((el) => { const r = refOf(el); byRef.set(r, new WeakRef(el)); return lineOf(el, r, clean(el.parentElement?.innerText || '', 50)); });
        throw new Error(`há ${hits.length} controles com "${target.texto}"; escolha um pelo número:\n${opts.join('\n')}`);
      }
      return hits[0];
    }
    throw new Error('diga qual controle: ref (ex.: @e12), texto ou seletor');
  }

  const bodyText = () => (document.body?.innerText || '').split('\n').map((l) => clean(l, 200)).filter(Boolean);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Faz a ação e conta o que mudou na tela: controles novos e textos novos (avisos, erros, valores). */
  async function act(fn) {
    const before = new Set(snapshot().lines);
    const textBefore = new Set(bodyText());
    const url = location.href;
    const result = fn();
    await sleep(SETTLE_MS);
    let snap;
    try { snap = snapshot(); } catch { snap = { lines: [] }; }
    const novos = snap.lines.filter((l) => !before.has(l));
    const after = new Set(snap.lines);
    const sumiram = [...before].filter((l) => !after.has(l)).length;
    const textos = bodyText().filter((l) => !textBefore.has(l)).slice(0, 15);
    return {
      ok: result !== false,
      mudou: novos.length > 0 || sumiram > 0 || textos.length > 0 || location.href !== url,
      novosControles: novos.slice(0, 40),
      controlesQueSumiram: sumiram,
      textosNovos: textos,
      ...(location.href !== url ? { url: location.href } : {}),
    };
  }

  function press(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const base = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerover', pointer));
    el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    el.focus?.({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', pointer));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.click();
  }

  function setValue(el, value) {
    if (el.tagName === 'SELECT') {
      const opt = [...el.options].find((o) => o.value === value || clean(o.text).toLowerCase() === clean(value).toLowerCase());
      if (!opt) throw new Error(`a lista não tem a opção "${value}"; opções: ${[...el.options].map((o) => clean(o.text, 30)).join(', ')}`);
      el.value = opt.value;
    } else if (el.isContentEditable) {
      el.textContent = value;
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ---------- estado do jogo: espelho do socket, com a mesma regra de mescla do jogo (shared/estado-delta) ----------
  // Dos pokémons fica só o que interessa (o jogo já guarda o resto); a pokédex não entra.

  const game = { socket: null, campos: null, pokemons: new Map(), hunts: [], bolas: [], pedras: null, eventos: [], offset: 0, at: 0 };
  const PK_FIELDS = ['id', 'speciesId', 'nome', 'level', 'hp', 'maxHp', 'slot', 'shiny', 'tipos'];
  const compactPk = (p, base = {}) => {
    const o = { ...base };
    for (const k of PK_FIELDS) if (p && k in p) o[k] = p[k];
    return o;
  };
  // Os eventos da batalha que respondem aos pedidos (e os que o piloto quer saber); o resto (ataques, spawns,
  // poção usada) passa direto sem ser lido.
  const EVENT_KINDS = ['hunt', 'centro', 'curado', 'joy', 'compra', 'evolucao', 'aviso', 'xpPerdido', 'escapeRope', 'troca', 'outlandTier', 'autoHuntSemItens'];
  const EVENT_HINT = new RegExp(`"k":"(${EVENT_KINDS.join('|')})"`);
  const waiters = new Set();

  const NativeWS = window.WebSocket;
  if (typeof NativeWS === 'function') {
    window.WebSocket = new Proxy(NativeWS, {
      construct(target, args, newTarget) {
        const ws = Reflect.construct(target, args, newTarget);
        try {
          if (new URL(String(args[0]), location.href).host === location.host) {
            game.socket = ws;
            game.campos = null;
            ws.addEventListener('message', (e) => { if (ws === game.socket) receive(e.data); });
          }
        } catch { }
        return ws;
      },
    });
  }

  function event(e) {
    const keep = { em: Date.now(), k: e.k };
    for (const f of ['msg', 'params', 'nome', 'motivo', 'qtd', 'gasto', 'fala', 'de', 'trocaLivreEm']) if (e[f] !== undefined) keep[f] = e[f];
    game.eventos.push(keep);
    if (game.eventos.length > 40) game.eventos.shift();
    for (const w of [...waiters]) w(keep);
  }

  function receive(data) {
    if (typeof data !== 'string') return;
    const head = /^\{"t":"([^"]*)"/.exec(data);
    const t = head && head[1];
    if (t === 'batalha' ? !EVENT_HINT.test(data) : !['welcome', 'estado', 'erro', 'passe'].includes(t)) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m.t === 'welcome') {
      game.hunts = Array.isArray(m.hunts) ? m.hunts.map((h) => ({
        slug: h.slug, nome: h.nome, nivel: h.nivel, area: h.area || null, regiao: h.regiao || null,
        especies: Array.isArray(h.especies) ? h.especies.slice(0, 8).map((e) => e?.nome).filter(Boolean) : [],
      })) : [];
      game.bolas = Array.isArray(m.catalogoBolas) ? m.catalogoBolas.map((b) => ({ id: b.id, nome: b.nome, preco: b.priceGold, compravel: !!b.compravel })) : [];
      game.pedras = m.pedrasEvolucao || null;
      merge(m.estado, true);
    } else if (m.t === 'estado') {
      merge(m.estado, false);
    } else if (m.t === 'batalha') {
      for (const e of m.ev ?? []) if (e && EVENT_KINDS.includes(e.k)) event(e);
    } else if (m.t === 'erro') {
      event({ k: 'erro', msg: m.msg || m.chave, params: m.params });
    } else if (m.t === 'passe') {
      event({ k: 'passe', msg: m.resgate ? 'resgatado' : 'estado', params: m.resgate || null });
    }
  }

  function merge(p, full) {
    if (!p || typeof p !== 'object') return;
    const { cheio, pokemons: lista, pkMud, pkParcial, pkFora, dexMud, dexFora, pokedex, ...resto } = p;
    if (full || cheio || !game.campos) {
      game.campos = resto;
      game.pokemons = new Map((lista ?? []).map((k) => [k.id, compactPk(k)]));
    } else {
      Object.assign(game.campos, resto);
      if (lista) game.pokemons = new Map(lista.map((k) => [k.id, compactPk(k)]));
      for (const k of pkMud ?? []) game.pokemons.set(k.id, compactPk(k));
      for (const r of pkParcial ?? []) {
        const cur = game.pokemons.get(r?.id);
        if (cur) game.pokemons.set(r.id, compactPk(r, cur));
      }
      for (const id of pkFora ?? []) game.pokemons.delete(id);
    }
    if (typeof resto.servidorAgora === 'number') game.offset = resto.servidorAgora - Date.now();
    game.at = Date.now();
  }

  function where(c) {
    if (c.torre) return 'torre';
    if (c.casa?.dentro) return 'casa';
    if (c.boss?.arena) return 'arena';
    if (c.mistico) return 'mistico';
    if (c.safari?.dentro) return 'safari';
    if (c.noCentro) return 'centro';
    return c.huntSlug ? 'caca' : 'cidade';
  }

  function gameState() {
    const c = game.campos;
    const conectado = !!game.socket && game.socket.readyState === 1;
    if (!c) return { conectado, carregado: false };
    const now = Date.now() + game.offset;
    const secs = (t) => (typeof t === 'number' ? Math.max(0, Math.ceil((t - now) / 1000)) : 0);
    const lastHunt = [...game.eventos].reverse().find((e) => e.k === 'hunt');
    const hunt = game.hunts.find((h) => h.slug === c.huntSlug);
    const team = [...game.pokemons.values()].filter((p) => p.slot !== null && p.slot !== undefined).sort((a, b) => a.slot - b.slot);
    return {
      conectado,
      carregado: true,
      atualizadoHaSeg: Math.round((Date.now() - game.at) / 1000),
      nick: c.nick ?? null,
      nivel: c.level ?? null,
      xp: { total: c.xp ?? null, noNivel: c.xpNivel ?? null, proximo: c.xpProximo ?? null },
      ouro: c.gold ?? null,
      diamantes: c.diamonds ?? null,
      gemas: c.orbs ?? null,
      local: where(c),
      area: c.huntSlug ? { slug: c.huntSlug, nome: hunt?.nome ?? null, nivel: hunt?.nivel ?? null, outland: hunt?.area === 'outland' || undefined } : null,
      outlandTier: c.outlandTier ?? null,
      centroLiberaEmSeg: secs(c.centroLivreEm),
      trocaDeAreaLiberaEmSeg: secs(c.trocaLivreEm ?? lastHunt?.trocaLivreEm),
      ativoId: c.activeId ?? null,
      time: team.map((p) => ({ id: p.id, nome: p.nome, especieId: p.speciesId, nivel: p.level, hp: p.hp, maxHp: p.maxHp, ativo: p.id === c.activeId, desmaiado: (p.hp ?? 1) <= 0, shiny: !!p.shiny, tipos: p.tipos })),
      pokemonsNaColecao: game.pokemons.size,
      bolas: c.balls ?? {},
      itens: c.items ?? {},
      automacao: c.automation ?? null,
      pedrasEvolucao: game.pedras,
      eventos: game.eventos.slice(-12),
    };
  }

  function sendGame(msg) {
    if (!game.socket || game.socket.readyState !== 1) throw new Error('a conta não está conectada ao jogo');
    game.socket.send(JSON.stringify(msg));
    return true;
  }

  /**
   * Manda um pedido ao jogo e espera a resposta: o evento de sucesso (okKinds), uma recusa (aviso/erro) ou
   * nada até o prazo. O jogo não numera pedidos, então um aviso que chegue nesse meio conta como recusa.
   */
  function command(msg, okKinds = [], ms = 8000) {
    return new Promise((resolve) => {
      let timer = null;
      const finish = (r) => {
        waiters.delete(w);
        clearTimeout(timer);
        resolve(r);
      };
      const w = (e) => {
        if (okKinds.includes(e.k)) finish({ ok: true, evento: e });
        else if (e.k === 'aviso' || e.k === 'erro') finish({ ok: false, recusa: e.msg ?? null, params: e.params ?? null });
      };
      waiters.add(w);
      timer = setTimeout(() => finish({ ok: null, semResposta: true }), Math.min(60000, Math.max(500, Number(ms) || 8000)));
      try {
        sendGame(msg);
      } catch (err) {
        finish({ ok: false, recusa: err.message });
      }
    });
  }

  /** auto.set: o jogo não responde com evento, só com o delta de `automation`. */
  async function setAuto(patch) {
    const auto = game.campos?.automation;
    if (!auto || typeof auto !== 'object') throw new Error('o estado da conta ainda não chegou');
    sendGame({ t: 'auto.set', ...auto, ...patch });
    const before = JSON.stringify(auto);
    for (let i = 0; i < 12 && JSON.stringify(game.campos?.automation) === before; i++) await sleep(150);
    return game.campos?.automation ?? null;
  }

  /** Espera a trava de combate soltar (centroLivreEm ≤ agora do servidor). Devolve os segundos que faltam (0 = livre). */
  async function waitCombatFree(seconds) {
    const end = Date.now() + Math.min(120, Math.max(0, Number(seconds) || 0)) * 1000;
    for (;;) {
      const t = game.campos?.centroLivreEm;
      const left = typeof t === 'number' ? t - (Date.now() + game.offset) : 0;
      if (left <= 0) return 0;
      if (Date.now() >= end) return Math.ceil(left / 1000);
      await sleep(Math.min(250, Math.max(50, left)));
    }
  }

  const KEYS = { enter: ['Enter', 13], escape: ['Escape', 27], esc: ['Escape', 27], tab: ['Tab', 9], espaco: [' ', 32], space: [' ', 32], backspace: ['Backspace', 8], delete: ['Delete', 46], arrowup: ['ArrowUp', 38], arrowdown: ['ArrowDown', 40], arrowleft: ['ArrowLeft', 37], arrowright: ['ArrowRight', 39] };

  const api = {
    game: () => gameState(),
    hunts: () => game.hunts,
    bolas: () => game.bolas,
    pokemons: () => [...game.pokemons.values()],
    send: (msg) => sendGame(msg),
    command: (msg, okKinds, ms) => command(msg, okKinds, ms),
    setAuto: (patch) => setAuto(patch),
    waitCombatFree: (seconds) => waitCombatFree(seconds),
    events: (since) => game.eventos.filter((e) => e.em > (Number(since) || 0)),
    snapshot: (opts) => {
      const s = snapshot(opts || {});
      return { url: location.href, titulo: document.title, ...s };
    },
    read: (opts = {}) => {
      const root = opts.seletor ? document.querySelector(opts.seletor) : document.body;
      if (!root) throw new Error(`nada na página com o seletor ${opts.seletor}`);
      const lines = (root.innerText || '').split('\n').map((l) => clean(l, 300)).filter(Boolean);
      const text = lines.join('\n');
      return { url: location.href, texto: text.slice(0, MAX_TEXT), cortado: text.length > MAX_TEXT };
    },
    click: (target) => act(() => press(element(target))),
    fill: (target, value) => act(() => setValue(element(target), String(value ?? ''))),
    key: (name, target) => act(() => {
      const el = target && (target.ref || target.seletor || target.texto) ? element(target) : document.activeElement || document.body;
      const [key, code] = KEYS[String(name).toLowerCase()] || [String(name), String(name).toUpperCase().charCodeAt(0)];
      for (const type of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true, composed: true }));
      if (key === 'Enter' && el.form && el.tagName !== 'TEXTAREA') el.form.requestSubmit?.();
    }),
    scroll: (target, dir, amount) => act(() => {
      const px = Number(amount) || 600;
      const dy = dir === 'cima' || dir === 'up' ? -px : px;
      if (target && (target.ref || target.seletor || target.texto)) {
        const el = element(target);
        if (el.scrollHeight > el.clientHeight) el.scrollBy(0, dy);
        else el.scrollIntoView({ block: 'center' });
      } else {
        window.scrollBy(0, dy);
        document.scrollingElement?.scrollBy(0, dy);
      }
    }),
    waitText: async (text, seconds) => {
      const want = clean(text).toLowerCase();
      const end = Date.now() + Math.min(60, Math.max(1, Number(seconds) || 10)) * 1000;
      while (Date.now() < end) {
        if ((document.body?.innerText || '').replace(/\s+/g, ' ').toLowerCase().includes(want)) return { achou: true };
        await sleep(250);
      }
      return { achou: false };
    },
  };

  Object.defineProperty(window, '__deckControl', { value: Object.freeze(api) });
})();
