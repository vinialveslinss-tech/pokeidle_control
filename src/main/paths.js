'use strict';
// Onde ficam os dados do app (logins, deck.json, registros).

const fs = require('fs');
const path = require('path');

const APP_NAME = 'PokeIdle Control';
const OLD_NAMES = ['PokeIdle Deck Leve']; // nomes anteriores do app

/**
 * A pasta de dados dentro de `appData`. Se só existir a de um nome antigo, ela é renomeada uma vez,
 * levando contas e logins. Se a renomeação falhar (versão antiga ainda aberta), usa a antiga desta vez.
 */
function dataDirIn(appData, override) {
  if (override) return path.resolve(override);
  const dir = path.join(appData, APP_NAME);
  if (fs.existsSync(dir)) return dir;
  for (const name of OLD_NAMES) {
    const old = path.join(appData, name);
    if (!fs.existsSync(old)) continue;
    try {
      fs.renameSync(old, dir);
      return dir;
    } catch {
      return old;
    }
  }
  return dir;
}

module.exports = { APP_NAME, dataDirIn };
