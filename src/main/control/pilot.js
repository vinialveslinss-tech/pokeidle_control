'use strict';
// O piloto automático: o app cuida das contas sozinho, sem IA, seguindo o plano (faixas de nível → área de
// caça e estoque mínimo, regra de caixa, passe diário, evolução com pedra, automação do jogo ligada).
// Lê o estado pelo socket da conta (barato: uma leitura a cada poucos minutos) e só age quando falta algo.
// Tudo o que faz vai para o registro de ações, como as IAs. Nunca usa "Desistir do Combate".

const { actions, pickHunt, currentTier } = require('./game');
const { catalog, findItem } = require('./catalog');
const { normalizePlan } = require('../store');

const TICK = 20_000;
const AREA_GAP = 90_000; // no máximo uma troca de área a cada 1,5 min por conta
const AUTO_GAP = 10 * 60_000; // automação do jogo: confere a cada 10 min (não briga com quem mexe na mão)
const EVOLVE_RETRY = 3600_000;
const BUSY = new Set(['torre', 'arena', 'mistico', 'casa', 'safari']);
const MAX_QTY = 9999;

const spDay = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('pt-BR');

class Pilot {
  constructor(control) {
    this.ctl = control;
    this.deck = control.deck;
    this.rts = new Map(); // id → estado do piloto naquela conta
    this.timer = null;
    this.running = false;
  }

  get cfg() {
    return this.deck.config.pilot;
  }

  rt(id) {
    if (!this.rts.has(id)) this.rts.set(id, { nextAt: Date.now() + 15_000 + this.rts.size * 7000, status: 'aguardando a primeira volta', areaAt: 0, autoAt: 0, evolveAt: 0, passDay: null, retreat: false, said: new Set(), last: null });
    return this.rts.get(id);
  }

  isOn(id) {
    return this.cfg.on[id] === true;
  }

  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const acc of this.deck.config.accounts) {
        if (!this.isOn(acc.id) || acc.off) continue;
        const rt = this.rt(acc.id);
        if (Date.now() < rt.nextAt) continue;
        rt.nextAt = Date.now() + this.cfg.intervalMin * 60_000;
        await this.ctl.serial(acc.id, () => this.cycle(acc)).catch((err) => { rt.status = `erro: ${err.message}`; });
        this.changed();
      }
    } finally {
      this.running = false;
    }
  }

  /** Roda a volta já (ex.: logo depois de ligar). */
  soon(id) {
    this.rt(id).nextAt = Date.now();
    setTimeout(() => this.tick(), 500);
  }

  // ---------- uma volta numa conta ----------

  async cycle(acc) {
    const rt = this.rt(acc.id);
    const plan = this.cfg.plan;
    let s;
    try {
      this.ctl.gameWc(acc.id);
      s = await actions.state(this.ctl, acc);
    } catch (err) {
      rt.status = err.message;
      return;
    }
    const band = [...plan.faixas].reverse().find((f) => (s.nivel ?? 0) >= f.nivel) || plan.faixas[0];
    Object.assign(rt, { nivel: s.nivel, local: s.local, area: s.area?.nome || null, ouro: s.ouro, faixa: band.nivel });
    if (BUSY.has(s.local)) {
      rt.status = `em "${s.local}": o piloto espera sair`;
      return;
    }

    let cat;
    try {
      cat = await catalog();
    } catch (err) {
      rt.status = err.message;
      return;
    }
    const potion = findItem(cat, plan.pocao, (i) => i.categoria === 'heal' && i.preco > 0);
    const revive = findItem(cat, plan.revive, (i) => i.categoria === 'revive' && i.preco > 0);
    if (!potion) this.sayOnce(acc, rt, `pocao:${plan.pocao}`, `não achei a poção "${plan.pocao}" no Market; corrija o plano`);
    if (!revive) this.sayOnce(acc, rt, `revive:${plan.revive}`, `não achei o revive "${plan.revive}" no Market; corrija o plano`);
    rt.pocoes = potion ? Number(s.itens?.[potion.id]) || 0 : null;
    rt.revives = revive ? Number(s.itens?.[revive.id]) || 0 : null;

    // Regra de caixa (ex.: Rhydon com menos de 300 mil → Onix até juntar o dobro).
    let target = band.area;
    if (band.ouroMinimo && band.recuo) {
      if (s.ouro < band.ouroMinimo) rt.retreat = true;
      else if (s.ouro >= band.ouroMinimo * 2) rt.retreat = false;
      if (rt.retreat) target = band.recuo;
    } else rt.retreat = false;
    rt.alvo = target;

    let acted = false;
    const restockOn = !!acc.restock?.on;

    // 1. A automação do jogo ligada (poções, revive, voltar para a hunt).
    if (plan.ajustarAutomacao && Date.now() - rt.autoAt > AUTO_GAP && s.automacao) {
      rt.autoAt = Date.now();
      const a = s.automacao;
      const patch = {};
      if (a.autoPotion !== true) patch.usarPocoes = true;
      if (Math.abs((Number(a.hpLimiar) || 0.3) - plan.hpLimiar / 100) > 0.001) patch.hpLimiar = plan.hpLimiar;
      if (potion && !restockOn && !(a.potionIds || []).includes(potion.id)) patch.pocoes = [String(potion.id), ...(a.potionIds || []).map(String)];
      if (a.autoRevive !== true) patch.usarRevive = true;
      if (revive && !(a.reviveIds || []).includes(revive.id)) patch.revives = [...(a.reviveIds || []).map(String), String(revive.id)];
      if (a.autoVoltarHunt !== true) patch.voltarParaHunt = true;
      if (Object.keys(patch).length) acted = (await this.act(acc, 'automacao', 'Automação do jogo', patch, () => actions.automation(this.ctl, acc, patch))) || acted;
    }

    // 2. Estoque (se a Recompra da conta estiver ligada, o estoque é dela).
    if (plan.comprar && !restockOn) {
      for (const [item, want] of [[potion, band.pocoes], [revive, band.revives]]) {
        if (!item || !(want > 0)) continue;
        const have = Number(s.itens?.[item.id]) || 0;
        if (have >= want) continue;
        const afford = Math.floor((Number(s.ouro) || 0) / item.preco);
        const qty = Math.min(MAX_QTY, Math.ceil(want * 1.2) - have, afford);
        if (qty < 1) {
          this.sayOnce(acc, rt, `ouro:${item.id}:${band.nivel}`, `${item.nome}: tem ${fmt(have)}, o plano pede ${fmt(want)} e não há ouro para comprar`);
          continue;
        }
        const ok = await this.act(acc, 'comprar', 'Comprar', { item: item.nome, quantidade: qty }, () => actions.buy(this.ctl, acc, { item: String(item.id), quantidade: qty }));
        if (ok) {
          acted = true;
          s = await actions.state(this.ctl, acc).catch(() => s);
        }
      }
    }

    // 3. No Centro: curar quem precisa.
    if (s.local === 'centro' && s.time.some((p) => (p.hp ?? 0) < (p.maxHp ?? 0))) {
      acted = (await this.act(acc, 'curar', 'Curar o time', {}, () => actions.heal(this.ctl, acc))) || acted;
    }

    // 4. Passe de batalha do dia.
    if (plan.passe && (s.nivel ?? 0) >= 10 && rt.passDay !== spDay()) {
      rt.passDay = spDay();
      acted = (await this.act(acc, 'resgatar_passe', 'Resgatar passe', {}, () => actions.claimPass(this.ctl, acc))) || acted;
    }

    // 5. Evoluir o ativo quando tiver nível e a pedra na mochila.
    if (plan.evoluir && Date.now() > rt.evolveAt) {
      const pk = s.time.find((p) => p.ativo);
      const sp = pk && cat.especies.get(pk.especieId);
      const stone = sp && (s.pedrasEvolucao?.[sp.tipo] ?? s.pedrasEvolucao?.NORMAL);
      if (pk && sp?.evoluiPara && !pk.shiny && (pk.nivel ?? 0) >= sp.evoluiNivel && stone?.itemId && Number(s.itens?.[stone.itemId]) >= 1) {
        const ok = await this.act(acc, 'evoluir', 'Evoluir pokémon', { pokemon: pk.nome }, () => actions.evolve(this.ctl, acc, { pokemon: String(pk.id) }));
        if (!ok) rt.evolveAt = Date.now() + EVOLVE_RETRY;
        acted = ok || acted;
      }
    }

    // 6. A área certa para o nível.
    if (plan.trocarArea) {
      if (acted) s = await actions.state(this.ctl, acc).catch(() => s);
      let hunt = null;
      try {
        hunt = pickHunt(await this.ctl.page(acc.id, 'hunts'), target);
      } catch (err) {
        this.sayOnce(acc, rt, `area:${target}`, `plano: ${err.message}`);
      }
      const here = s.local === 'caca' && s.area?.slug === hunt?.slug && (!hunt?.tier || currentTier(s) === hunt.tier);
      const short = plan.comprar && !restockOn && ((potion && band.pocoes > 0 && rt.pocoes < band.pocoes / 2) || (revive && band.revives > 0 && rt.revives < 1));
      if (!hunt || here) {
        // nada
      } else if ((s.nivel ?? 0) < Math.max(hunt.nivel ?? 0, hunt.tierNivel ?? 0)) {
        this.sayOnce(acc, rt, `nivel:${hunt.slug}:${hunt.tier}`, `plano: ${hunt.tierNome || hunt.nome} pede nível ${Math.max(hunt.nivel ?? 0, hunt.tierNivel ?? 0)}; a conta está no ${s.nivel}`);
      } else if (s.local === 'centro' && short) {
        this.sayOnce(acc, rt, `semEstoque:${band.nivel}`, 'no Centro sem estoque mínimo e sem ouro para comprar: não volta para a caça assim');
      } else if (s.trocaDeAreaLiberaEmSeg > 0) {
        rt.status = `esperando a troca de área liberar (${s.trocaDeAreaLiberaEmSeg} s)`;
      } else if (Date.now() - rt.areaAt > AREA_GAP) {
        rt.areaAt = Date.now();
        const why = rt.retreat ? ` (caixa abaixo de ${fmt(band.ouroMinimo)})` : '';
        acted = (await this.act(acc, 'trocar_area', `Trocar de área${why}`, { area: hunt.nome }, () => actions.changeArea(this.ctl, acc, { area: hunt.slug, esperarCombate: 15 }))) || acted;
      }
    }

    if (!acted) rt.status = `ok: nível ${s.nivel ?? '?'} em ${s.local === 'caca' ? s.area?.nome || 'caça' : s.local}${rt.retreat ? ' (recuo de caixa)' : ''}`;
  }

  /** Faz uma ação e anota no registro (como as IAs, com o cliente "Piloto"). */
  async act(acc, name, title, args, fn) {
    const rt = this.rt(acc.id);
    const started = Date.now();
    const tool = { name, title, level: 'atalhos' };
    try {
      const result = await fn();
      this.ctl.record({ client: 'Piloto', tool, account: acc, args, ok: true, result, ms: Date.now() - started });
      rt.last = `${new Date().toLocaleTimeString('pt-BR').slice(0, 5)} ${title}: ${typeof result === 'string' ? result : 'feito'}`;
      rt.status = rt.last;
      return true;
    } catch (err) {
      this.ctl.record({ client: 'Piloto', tool, account: acc, args, ok: false, result: err.message, ms: Date.now() - started });
      rt.status = `${title}: ${err.message}`;
      return false;
    }
  }

  sayOnce(acc, rt, key, text) {
    rt.status = text;
    if (rt.said.has(key)) return;
    rt.said.add(key);
    this.ctl.record({ client: 'Piloto', tool: { name: 'aviso', title: 'Aviso', level: null }, account: acc, args: {}, ok: false, result: text, ms: 0 });
  }

  // ---------- janela, IA e configuração ----------

  info() {
    return {
      intervalMin: this.cfg.intervalMin,
      plan: this.cfg.plan,
      accounts: this.deck.config.accounts.map((a, i) => {
        const rt = this.rts.get(a.id);
        return {
          id: a.id, numero: i + 1, name: a.name, on: this.isOn(a.id), off: a.off, recompra: !!a.restock?.on,
          status: !this.isOn(a.id) ? 'desligado' : rt?.status || 'aguardando a primeira volta',
          nivel: rt?.nivel ?? null, local: rt?.local ?? null, area: rt?.area ?? null, alvo: rt?.alvo ?? null,
          ouro: rt?.ouro ?? null, pocoes: rt?.pocoes ?? null, revives: rt?.revives ?? null, recuo: !!rt?.retreat,
          proximaEmSeg: rt && this.isOn(a.id) ? Math.max(0, Math.round((rt.nextAt - Date.now()) / 1000)) : null,
        };
      }),
    };
  }

  set(patch) {
    const c = this.cfg;
    if (patch.on && typeof patch.on === 'object') {
      for (const [id, v] of Object.entries(patch.on)) {
        if (!this.deck.store.account(id)) continue;
        if (v) {
          c.on[id] = true;
          const rt = this.rt(id);
          rt.said.clear();
          rt.autoAt = 0;
          this.soon(id);
        } else delete c.on[id];
      }
    }
    if (patch.intervalMin !== undefined) c.intervalMin = Math.min(60, Math.max(1, Math.trunc(Number(patch.intervalMin) || 2)));
    if (patch.plan) {
      c.plan = normalizePlan(patch.plan);
      for (const rt of this.rts.values()) rt.said.clear();
    }
    this.deck.store.save();
    this.changed();
    return this.info();
  }

  changed() {
    this.deck.modules.windows?.broadcast('ia.html', 'pilot-changed', null);
    this.deck.scheduleRefresh?.();
  }
}

const TOOLS = [
  {
    name: 'piloto_automatico',
    title: 'Piloto automático',
    level: 'ler',
    description: 'O piloto automático do app (sem IA): por conta, se está ligado, o que viu e fez por último, e o plano (faixas de nível → área e estoque mínimo, regra de caixa, passe, evolução). Com conta e ligado, liga/desliga o piloto nela (exige permissão "atalhos").',
    input: {
      conta: { type: 'string', description: 'Opcional: a conta a ligar/desligar.' },
      ligado: { type: 'boolean', description: 'Opcional: liga (true) ou desliga (false) o piloto na conta.' },
    },
    optionalAccount: true,
    run: (ctl, a, acc) => {
      if (acc && typeof a.ligado === 'boolean') {
        ctl.check(acc, 'atalhos');
        ctl.pilot.set({ on: { [acc.id]: a.ligado } });
      }
      return ctl.pilot.info();
    },
  },
  {
    name: 'plano_piloto',
    title: 'Mudar o plano do piloto',
    level: 'total',
    description: 'Troca o plano do piloto automático (vale para todas as contas). Mande o plano inteiro: faixas [{nivel, area, pocoes, revives, ouroMinimo?, recuo?}], pocao, revive, hpLimiar (%), ajustarAutomacao, trocarArea, comprar, evoluir, passe. Leia o atual com piloto_automatico antes.',
    input: { plano: { type: 'object' } },
    required: ['plano'],
    run: (ctl, a) => {
      if (ctl.cfg.paused) throw new Error('a IA está pausada pelo jogador');
      const blocked = ctl.deck.config.accounts.filter((x) => ctl.access(x.id) !== 'total');
      if (blocked.length) throw new Error(`o plano vale para todas as contas e a IA não tem permissão "total" em: ${blocked.map((x) => x.name).join(', ')}`);
      return ctl.pilot.set({ plan: a.plano }).plan;
    },
  },
];

module.exports = { Pilot, TOOLS };
