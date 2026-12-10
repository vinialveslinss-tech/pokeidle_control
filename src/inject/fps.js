// Limitador de quadros (novo no deck leve). O jogo desenha a cena com requestAnimationFrame, que roda na
// taxa do monitor (60–144 por segundo) em cada conta. Aqui os pedidos ficam numa fila e são atendidos no
// máximo N vezes por segundo, dormindo entre um quadro e outro (setTimeout), sem acordar a página a cada
// vsync. A lógica do jogo vem pelo socket e não depende disso: só a animação fica mais espaçada.
// __DECK_FPS__ = 0 é sem limite. O deck muda ao vivo por window.__deckFps.set(n).
(() => {
  if (window.top !== window || window.__deckFps) return;
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  let fps = __DECK_FPS__;
  let queue = new Map();
  let seq = 0;
  let last = -Infinity; // o primeiro quadro sai na hora
  let timer = 0;
  let nativeId = 0;
  let pending = false;

  function run(ts) {
    pending = false;
    timer = 0;
    nativeId = 0;
    last = performance.now();
    const due = queue;
    queue = new Map();
    for (const cb of due.values()) {
      try { cb(ts); } catch (e) { setTimeout(() => { throw e; }); }
    }
  }

  function schedule() {
    if (pending) return;
    pending = true;
    const wait = last + 1000 / fps - performance.now();
    if (wait < 4) nativeId = raf(run);
    else timer = setTimeout(() => { timer = 0; nativeId = raf(run); }, wait);
  }

  function requestAnimationFrame(cb) {
    if (!fps) return raf(cb);
    const id = -(++seq); // negativos: os do deck; positivos: os nativos
    queue.set(id, cb);
    schedule();
    return id;
  }

  function cancelAnimationFrame(id) {
    if (id < 0) {
      queue.delete(id);
      if (!queue.size && pending) {
        clearTimeout(timer);
        if (nativeId) caf(nativeId);
        pending = false; timer = 0; nativeId = 0;
      }
    } else caf(id);
  }

  window.requestAnimationFrame = requestAnimationFrame;
  window.cancelAnimationFrame = cancelAnimationFrame;

  Object.defineProperty(window, '__deckFps', {
    value: Object.freeze({
      set(n) {
        fps = Math.max(0, Math.min(240, Math.trunc(Number(n) || 0)));
        if (!fps && queue.size) {
          // Sem limite: o que estava na fila vai no próximo quadro de verdade.
          clearTimeout(timer);
          if (nativeId) caf(nativeId);
          pending = false;
          const due = queue;
          queue = new Map();
          for (const cb of due.values()) raf(cb);
        }
        return fps;
      },
      get: () => fps,
    }),
  });
})();
