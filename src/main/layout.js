'use strict';
// Onde fica cada conta. Mesmo desenho do original: 1 ocupa tudo, 2 lado a lado (ou empilhadas),
// 3 com duas em cima e a terceira esticada embaixo, 4 em grade 2x2; colunas; ou uma ampliada.

function grid(n, area, stacked, gap) {
  const halfW = Math.max(0, (area.w - gap) / 2);
  const halfH = Math.max(0, (area.h - gap) / 2);
  const right = area.x + halfW + gap;
  const bottom = area.y + halfH + gap;
  const cell = (x, y, w, h) => ({ x, y, w, h });
  switch (n) {
    case 0: return [];
    case 1: return [{ ...area }];
    case 2: return stacked
      ? [cell(area.x, area.y, area.w, halfH), cell(area.x, bottom, area.w, halfH)]
      : [cell(area.x, area.y, halfW, area.h), cell(right, area.y, halfW, area.h)];
    case 3: return [cell(area.x, area.y, halfW, halfH), cell(right, area.y, halfW, halfH), cell(area.x, bottom, area.w, halfH)];
    default: return [
      cell(area.x, area.y, halfW, halfH), cell(right, area.y, halfW, halfH),
      cell(area.x, bottom, halfW, halfH), cell(right, bottom, halfW, halfH),
    ];
  }
}

function columns(n, area, gap) {
  if (n === 0) return [];
  const w = Math.max(0, (area.w - gap * (n - 1)) / n);
  return Array.from({ length: n }, (_, i) => ({ x: area.x + i * (w + gap), y: area.y, w, h: area.h }));
}

/** `null` é conta escondida (as não ampliadas, no modo ampliada). */
function arrange(mode, n, focusedIndex, area, stacked, gap) {
  if (mode === 'focus' && focusedIndex != null && focusedIndex >= 0) {
    return Array.from({ length: n }, (_, i) => (i === focusedIndex ? { ...area } : null));
  }
  if (mode === 'columns') return columns(n, area, gap);
  return grid(n, area, stacked, gap);
}

module.exports = { grid, columns, arrange };
