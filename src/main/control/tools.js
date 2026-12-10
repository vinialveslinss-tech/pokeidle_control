'use strict';
// As ferramentas que qualquer IA enxerga (por MCP ou pela API HTTP). Cada uma diz o nível de permissão que
// exige na conta: ler < atalhos < total. Sem conta (listar_contas, registro_acoes) não há checagem por conta.

const { setUltraJs, evalIn } = require('../automation');
const game = require('./game');
const pilot = require('./pilot');

const CONTA = { type: 'string', description: 'A conta: número no deck (1 a 4), nome (ex.: "Conta 2") ou id.' };
const ALVO = {
  ref: { type: 'string', description: 'Número do controle tirado de ler_tela (ex.: "@e12").' },
  texto: { type: 'string', description: 'Ou o texto visível do controle (ex.: "Ir para o Centro Pokémon").' },
  seletor: { type: 'string', description: 'Ou um seletor CSS.' },
};
const target = (a) => ({ ref: a.ref, texto: a.texto, seletor: a.seletor });

const TOOLS = [
  {
    name: 'listar_contas',
    title: 'Listar contas',
    level: null,
    description: 'As contas do PokeIdle Control: número, nome, se está ligada/visível/escondida, login, ouro, ULTRA e a permissão que a IA tem em cada uma. Comece por aqui.',
    input: {},
    run: (ctl) => ctl.accountsInfo(),
  },
  {
    name: 'ler_tela',
    title: 'Ler a tela',
    level: 'ler',
    description: 'Retrato da tela de uma conta. modo "controles" (padrão): uma linha por botão/campo visível, com número (@e1, @e2…) para usar em clicar/preencher; rótulos repetidos vêm com o texto do bloco onde estão. modo "texto": o texto da página (avisos, valores, listas). Conta em ULTRA mostra só a caixa do ULTRA: use modo_ultra para sair antes.',
    input: { conta: CONTA, modo: { type: 'string', enum: ['controles', 'texto'] }, seletor: { type: 'string', description: 'Opcional: limita a uma parte da página (CSS).' } },
    required: ['conta'],
    run: async (ctl, a, acc) => {
      if (a.modo === 'texto') {
        const r = await ctl.page(acc.id, 'read', [{ seletor: a.seletor }]);
        return `${r.url}\n${r.texto}${r.cortado ? '\n[…texto cortado; use seletor para ler uma parte]' : ''}`;
      }
      const r = await ctl.page(acc.id, 'snapshot', [{ seletor: a.seletor }]);
      const head = `${acc.name} — ${r.titulo} (${r.url})\n${r.total} controles visíveis${r.truncated ? `, mostrando ${r.lines.length}` : ''}:`;
      return [head, ...r.lines].join('\n');
    },
  },
  {
    name: 'foto_tela',
    title: 'Foto da tela',
    level: 'ler',
    description: 'Foto (JPEG) do que a conta mostra agora. Mais cara que ler_tela; use quando precisar ver imagens, cores ou posições.',
    input: { conta: CONTA, largura: { type: 'integer', description: 'Largura máxima em pixels (padrão 900).' } },
    required: ['conta'],
    run: async (ctl, a, acc) => ctl.screenshot(acc.id, a.largura),
  },
  {
    name: 'clicar',
    title: 'Clicar',
    level: 'total',
    description: 'Clica num controle da conta (pelo número de ler_tela, pelo texto ou por seletor) e diz o que mudou na tela: controles novos, textos novos (avisos/erros) e se sumiu algo.',
    input: { conta: CONTA, ...ALVO },
    required: ['conta'],
    run: (ctl, a, acc) => ctl.page(acc.id, 'click', [target(a)]),
  },
  {
    name: 'preencher',
    title: 'Preencher campo',
    level: 'total',
    description: 'Escreve um valor num campo ou escolhe uma opção numa lista (pelo texto ou valor da opção) e diz o que mudou.',
    input: { conta: CONTA, ...ALVO, valor: { type: 'string', description: 'O que escrever ou a opção a escolher.' } },
    required: ['conta', 'valor'],
    run: (ctl, a, acc) => ctl.page(acc.id, 'fill', [target(a), a.valor]),
  },
  {
    name: 'tecla',
    title: 'Apertar tecla',
    level: 'total',
    description: 'Aperta uma tecla (Enter, Escape, Tab, espaco, setas ou uma letra) no controle indicado ou no que está em foco.',
    input: { conta: CONTA, tecla: { type: 'string' }, ...ALVO },
    required: ['conta', 'tecla'],
    run: (ctl, a, acc) => ctl.page(acc.id, 'key', [a.tecla, target(a)]),
  },
  {
    name: 'rolar',
    title: 'Rolar',
    level: 'ler',
    description: 'Rola a página ou uma lista (indique o controle/lista) para cima ou para baixo.',
    input: { conta: CONTA, direcao: { type: 'string', enum: ['baixo', 'cima'] }, pixels: { type: 'integer' }, ...ALVO },
    required: ['conta'],
    run: (ctl, a, acc) => ctl.page(acc.id, 'scroll', [target(a), a.direcao || 'baixo', a.pixels]),
  },
  {
    name: 'esperar_texto',
    title: 'Esperar um texto',
    level: 'ler',
    description: 'Espera até um texto aparecer na tela da conta (no máximo 60 s). Use depois de uma ação que demora.',
    input: { conta: CONTA, texto: { type: 'string' }, segundos: { type: 'integer', description: 'Padrão 10.' } },
    required: ['conta', 'texto'],
    run: (ctl, a, acc) => ctl.page(acc.id, 'waitText', [a.texto, a.segundos], 65_000),
  },
  {
    name: 'executar_js',
    title: 'Rodar JavaScript',
    level: 'total',
    description: 'Roda JavaScript na página da conta (corpo de função async; use return para devolver um valor JSON). Para o que as outras ferramentas não cobrem.',
    input: { conta: CONTA, codigo: { type: 'string' } },
    required: ['conta', 'codigo'],
    run: async (ctl, a, acc) => {
      const wc = ctl.gameWc(acc.id);
      const code = `(async () => { try { const r = await (async () => { ${a.codigo}\n })(); return { ok: true, r: r === undefined ? null : JSON.parse(JSON.stringify(r)) }; } catch (e) { return { ok: false, erro: String(e && e.message || e) }; } })()`;
      const out = await evalIn(wc, code, 30_000);
      if (!out?.ok) throw new Error(out?.erro || 'o código falhou');
      return out.r;
    },
  },
  {
    name: 'modo_ultra',
    title: 'Modo ULTRA',
    level: 'atalhos',
    description: 'Liga ou desliga o modo ULTRA Economia do jogo numa conta (sem conta: em todas que a IA pode mexer). Desligue para usar a tela do jogo e ligue de novo ao terminar: economiza CPU.',
    input: { conta: { ...CONTA, description: 'Opcional: a conta; sem ela, todas.' }, ligado: { type: 'boolean' } },
    required: ['ligado'],
    optionalAccount: true,
    run: async (ctl, a, acc) => {
      const out = {};
      for (const x of acc ? [acc] : ctl.allowed('atalhos')) {
        const wc = ctl.gameWc(x.id);
        const ok = await evalIn(wc, setUltraJs(!!a.ligado));
        ctl.deck.rt(x.id).ultraWanted = !!a.ligado;
        out[x.name] = ok === true ? (a.ligado ? 'ULTRA ligado' : 'ULTRA desligado') : 'não deu (a conta está numa tela sem o botão; tente de novo)';
      }
      return out;
    },
  },
  {
    name: 'recarregar_conta',
    title: 'Recarregar conta',
    level: 'atalhos',
    description: 'Recarrega a página da conta (como F5). Use se a conta travou ou ficou sem conexão.',
    input: { conta: CONTA },
    required: ['conta'],
    run: (ctl, a, acc) => {
      ctl.deck.reload(acc.id);
      return 'recarregando';
    },
  },
  ...game.TOOLS,
  ...pilot.TOOLS,
  {
    name: 'registro_acoes',
    title: 'Registro de ações',
    level: null,
    description: 'As últimas ações feitas pelas IAs e pelo piloto automático (quem, em qual conta, o quê e o resultado).',
    input: { quantas: { type: 'integer', description: 'Padrão 30.' } },
    run: (ctl, a) => ctl.log.slice(-Math.min(200, Math.max(1, Number(a.quantas) || 30))).map((e) => e.line),
  },
];

module.exports = { TOOLS };
