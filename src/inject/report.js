// A página do jogo manda ao deck, a cada segundo, o resumo da recompra (o recompra.js acompanha o socket
// do jogo: ouro, estoque, registro), se está na tela de login e o estado do ULTRA.
// Adaptado de pokeidleDeck (MIT, (c) 2026 Darlan H.), src-tauri/scripts/report.js.
(() => {
  if (window.top !== window || window.__deckReport) return;
  Object.defineProperty(window, '__deckReport', { value: true });

  const loginScreen = () => {
    const p = document.querySelector('#portal'), l = document.querySelector('#login');
    return !!p && !!l && !p.classList.contains('hidden') && !l.classList.contains('hidden');
  };
  const ultra = () => {
    if (document.documentElement.classList.contains('modo-ultra')) return 'on';
    let chosen = false;
    try { chosen = localStorage.getItem('cfg-ultra') === '1'; } catch { }
    if (chosen) return 'chosen';
    return document.querySelector('#app:not(.hidden)') ? 'off' : 'out';
  };

  setInterval(() => {
    const bridge = window.__deck;
    if (!bridge) return;
    let s = null;
    try { s = window.__deckRecompra ? window.__deckRecompra.summary() : null; } catch { }
    bridge.report({
      gold: s && s.connected ? s.gold : null,
      nick: (s && s.nick) || null,
      connected: !!(s && s.connected),
      login: loginScreen(),
      ultra: ultra(),
      url: location.href,
      restock: s,
    });
  }, 1000);
})();
