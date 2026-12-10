// A ponte da Shiny WishList da extensão /hunt: a página pede por postMessage e o deck busca fora da página
// (a CSP do jogo barraria). Adaptado de pokeidleDeck (MIT), src-tauri/src/hunt.rs (BRIDGE_JS).
(() => {
  if (window.top !== window || window.__deckHuntBridge) return;
  Object.defineProperty(window, '__deckHuntBridge', { value: true });
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.tipo !== 'pih:wishlist:pedir') return;
    const reply = (body) => postMessage({ tipo: 'pih:wishlist:lista', id: ev.data.id, ...body }, location.origin);
    if (!window.__deck) return reply({ erro: 'sem o deck' });
    window.__deck.wishlist().then((dados) => reply({ dados }), (erro) => reply({ erro: String(erro) }));
  });
})();
