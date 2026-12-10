'use strict';
// Quanto o app gasta: RAM e CPU de cada processo do Chromium, separados em jogo (por conta) e app.
// Uma leitura a cada 3 s (barata: o Chromium já tem os números). Também é aqui o "guarda de memória":
// conta que passa do limite por 3 leituras seguidas recarrega sozinha (vazamento de memória do jogo).

const { app } = require('electron');

const EVERY = 3000;

class Metrics {
  constructor(deck) {
    this.deck = deck;
    this.over = new Map(); // id → leituras seguidas acima do limite
    this.last = null;
    this.timer = null;
  }

  start() {
    this.timer = setInterval(() => this.sample(), EVERY);
  }

  /** Os processos de uma página: o dela e os dos iframes de outros sites (cada um no seu processo). */
  static framePids(wc) {
    const out = new Set();
    try {
      if (wc.isDestroyed()) return out;
      const pid = wc.getOSProcessId();
      if (pid > 0) out.add(pid);
      for (const frame of wc.mainFrame?.framesInSubtree || []) {
        if (frame.osProcessId > 0) out.add(frame.osProcessId);
      }
    } catch { }
    return out;
  }

  sample() {
    let metrics;
    try {
      metrics = app.getAppMetrics();
    } catch {
      return;
    }
    const perAccount = new Map(); // pid → id
    for (const { id, wc } of this.deck.gameViews()) {
      for (const pid of Metrics.framePids(wc)) perAccount.set(pid, id);
    }
    const accounts = {};
    const totals = { game: 0, app: 0, cpu: 0, gpu: 0, processes: metrics.length };
    for (const m of metrics) {
      const mb = (m.memory?.workingSetSize || 0) / 1024;
      const cpu = m.cpu?.percentCPUUsage || 0;
      totals.cpu += cpu;
      const id = perAccount.get(m.pid);
      if (id) {
        const a = (accounts[id] ||= { mem: 0, cpu: 0 });
        a.mem += mb;
        a.cpu += cpu;
        totals.game += mb;
      } else {
        totals.app += mb;
        if (m.type === 'GPU') totals.gpu += mb;
      }
    }
    for (const a of Object.values(accounts)) {
      a.mem = Math.round(a.mem);
      a.cpu = Math.round(a.cpu * 10) / 10;
    }
    for (const k of ['game', 'app', 'gpu']) totals[k] = Math.round(totals[k]);
    totals.cpu = Math.round(totals.cpu * 10) / 10;
    // A CPU do Chromium é por núcleo (100% = um núcleo inteiro); o Gerenciador de Tarefas divide pelos núcleos.
    totals.cores = require('os').cpus().length;
    this.last = { totals, accounts, at: Date.now() };
    this.deck.sendUi('metrics', this.last);
    this.guard(accounts);
  }

  guard(accounts) {
    const limit = this.deck.config.perf.memGuardMb;
    if (!limit) {
      this.over.clear();
      return;
    }
    for (const [id, a] of Object.entries(accounts)) {
      const n = a.mem > limit ? (this.over.get(id) || 0) + 1 : 0;
      this.over.set(id, n);
      if (n >= 3) {
        this.over.set(id, 0);
        const name = this.deck.store.account(id)?.name || id;
        console.log(`[deck] ${name} passou de ${limit} MB (${a.mem} MB): recarregando`);
        this.deck.note(id, `memória em ${a.mem} MB: recarregando`);
        this.deck.reload(id);
      }
    }
  }
}

module.exports = { Metrics };
