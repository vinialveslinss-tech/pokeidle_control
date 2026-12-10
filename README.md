# PokeIdle Control

Até 4 contas do [PokeIdle](https://pokeidle.io) numa janela só, com recompra, eco, ULTRA e /hunt. Baseado no
[PokeIdle Deck](https://github.com/darlanhms/pokeidleDeck) (sem as lives da Twitch/Kick), reconstruído para
**gastar o mínimo de memória e processador** no Windows.

## Como abrir

Dê dois cliques em **`Abrir PokeIdle Control.cmd`**. Na primeira vez ele instala o Electron (~100 MB, uma vez só).
Ou, num terminal: `npm install` e depois `npm start`.

Os dados (logins, configuração, registro) ficam em `%APPDATA%\PokeIdle Control`. O menu **⋯ → Abrir a pasta de
dados** leva até lá. Quem usou a versão com o nome antigo (`PokeIdle Deck Leve`) não perde nada: a pasta é
renomeada sozinha na primeira vez que o app abre.

## Por que gasta menos que o original

| | Original no Windows | PokeIdle Control |
|---|---|---|
| Navegador | Um WebView2 inteiro **por conta**: 4× processo principal + GPU + rede + utilitários | **Um** navegador para as 4; cada conta numa partição isolada (login e cookies separados) |
| Conta escondida (modo ampliada, janela minimizada ou coberta) | Continua desenhando a cena | **Não desenha nada.** Os timers do jogo seguem exatos (medido: 403 batidas em 403 s, sem atraso), então o socket e a caçada continuam |
| Contas visíveis | Na taxa do monitor (60–144 quadros/s cada) | **Limitador de quadros**: a conta selecionada/ampliada a 30/s, as outras a 12/s (ajustável) |
| ULTRA | Liga/desliga em todas | Também **automático por conta**: liga nas escondidas e desliga ao voltar para a tela |
| Memória que cresce | — | **Guarda de memória** opcional: a conta que passar do limite recarrega sozinha |
| Consumo | — | RAM e CPU por conta no cabeçalho, e o total (jogo · app · GPU) na barra de baixo |

Tudo isso fica em **⚡ Economia**, na barra de cima.

## O que ele faz

- **Contas**: 1 a 4 numa janela, em grade, colunas ou uma ampliada (Ctrl+1/2/3; Ctrl+Shift+1…4 amplia uma conta).
  Adicionar (Ctrl+N), renomear (duplo clique no nome), trocar de lugar (arraste um cabeçalho sobre outro), silenciar,
  desligar (a página fecha de vez e não gasta nada), remover e restaurar. Zoom das contas (Ctrl +/−/0), tela cheia (F11),
  recarregar (F5).
- **Login com Google**: o Google não deixa entrar dentro de apps como este ("Esse navegador ou app pode não ser
  seguro"). Ao clicar em "Login com Google" numa conta, o app abre o Chrome (ou o Edge) comum, com um perfil só para
  isso, na página do jogo. Clique em "Login com Google" lá e entre; o app pega a sessão que o jogo guardou, fecha esse
  navegador, apaga a cópia da sessão e a conta entra logada aqui. Cada conta tem o próprio perfil de navegador
  (`login-navegador\<id da conta>` nos dados do app), que guarda só o login do Google dela: o Google de uma conta
  nunca entra sozinho na outra. Entrou no Google errado? ⋯ da conta → "Esquecer o Google desta conta". Login com e-mail e senha continua direto no app.
- **Cabeçalho de cada conta**: ouro, tempo rodando, RAM/CPU, ULTRA e estado da recompra.
- **Recompra** (🛒 no cabeçalho): compra pokébolas, poções e revives no Market do NPC quando o estoque cai abaixo do
  mínimo, sem deixar o ouro abaixo de um piso; escolhe a poção de melhor custo-benefício para o seu pokémon ativo e
  pode pô-la em 1º na fila do "Usar Poções".
- **Eco**: o clique numa conta se repete nas outras (pelo botão, não pela posição).
- **ULTRA** e **Menos animações**.
- **Onde caçar (/hunt)**: baixa e injeta a extensão /hunt for PokeIdle (⋯ → Onde caçar).
- **Piloto automático** (o app sozinho), **Gerente IA** (qualquer IA, de tempos em tempos) e **IA de fora** (Claude
  Code, Orca, Cursor, Gemini, Codex, LM Studio… por MCP): veja abaixo.

## Piloto automático: o app cuida das contas sozinho

Botão **🤖 IA** na barra de cima → **Piloto automático**. Liga por conta. A cada poucos minutos (padrão 2) o
piloto lê o estado da conta direto do jogo (nível, ouro, área, time, mochila) e só age quando falta algo:

1. deixa a automação do jogo ligada (poções abaixo de 60% do HP, revive, voltar para a hunt);
2. compra poções e revives quando ficam abaixo do mínimo da faixa (se a Recompra da conta estiver ligada, o
   estoque é dela);
3. no Centro, cura o time;
4. resgata o Passe de Batalha do dia (nível 10+);
5. evolui o pokémon ativo quando tem nível e a pedra na mochila (o NPC não vende pedras);
6. leva a conta para a área da faixa de nível, esperando a trava de combate. Nunca usa "Desistir do Combate".

O plano padrão é o do `leveling-plan.md` (rota Água / Squirtle): Geodude 1, Diglett 10, Charmander 20,
Rhyhorn 30, Graveler 40, Onix 60, Golem 80, Rhydon 100 (com menos de 300 mil de ouro recua para Onix até juntar o
dobro) e Outland 1 no 150, com os estoques mínimos de cada faixa. Tudo editável na janela (faixas, área, mínimos,
poção, revive, limiar de HP, o que o piloto pode fazer). Cada ação vai para o registro e aparece no cabeçalho da
conta com 🧭.

## Gerente IA: qualquer IA cuidando das contas

Na mesma janela, **Gerente IA**: o app chama a IA escolhida de tempos em tempos (padrão 1 h) ou quando você aperta
**Rodar agora**. Ela recebe o resumo das contas e do piloto e age com as mesmas ferramentas do MCP (abaixo), dentro
das permissões de cada conta. Serve para o que o piloto não cobre: conta travada, sem conexão, sem ouro, plano que
não serve mais. Escreva instruções suas no campo **Instruções**.

| Provedor | Como |
|---|---|
| Claude (Anthropic) | SDK oficial; Opus 5.5, Sonnet 5.5 ou Haiku 5.5. Sem chave usa `ANTHROPIC_API_KEY` ou o `ant auth login` do PC |
| OpenAI, Google Gemini, OpenRouter, Groq, DeepSeek | API compatível com OpenAI (endereço já preenchido; você digita o modelo e a chave) |
| Ollama, LM Studio | local e grátis, sem chave; use um modelo com suporte a ferramentas |
| Outra | qualquer serviço com `/chat/completions` e ferramentas |

A chave fica cifrada pelo Windows. Cada volta gasta tokens do provedor: menos passos e intervalos maiores custam
menos; o piloto faz a rotina sem custo. O gerente não usa `executar_js` nem `foto_tela`.

## IA de fora: qualquer uma pode ver e mexer nas contas

O app abre um acesso local (só deste PC, com token) que qualquer IA usa como ferramentas (MCP ou HTTP). Os atalhos
do jogo falam direto com o jogo pelo socket da conta (funcionam com o ULTRA ligado e dizem se o jogo aceitou); a
tela funciona como o navegador do Orca:

| Ferramenta | O que faz | Permissão |
|---|---|---|
| `listar_contas` | contas, situação, login, ouro, ULTRA | — |
| `estado_jogo` | nível, XP, ouro, diamantes, onde está, travas, time com HP, pokébolas e itens, automação, avisos do jogo | olhar |
| `areas_de_caca` | áreas, nível pedido, espécies, quais estão liberadas | olhar |
| `piloto_automatico` | o que o piloto está fazendo; liga/desliga por conta | olhar (ligar: atalhos) |
| `trocar_area` | vai para outra área (espera a trava de combate; "Outland 3" escolhe o tier) | atalhos |
| `ir_centro`, `curar` | sai pelo "Ir para o Centro Pokémon" (opcional: Escape Rope); cura com a enfermeira | atalhos |
| `comprar` | Market do NPC (pokébolas, poções, revives), confere o ouro | atalhos |
| `evoluir`, `trocar_ativo` | evolui (confere nível e pedra); troca o pokémon ativo | atalhos |
| `resgatar_passe`, `automacao` | passe do dia; poções/revive/voltar para a hunt/pokébolas do jogo | atalhos |
| `modo_ultra`, `recarregar_conta` | ULTRA liga/desliga; F5 | atalhos |
| `ler_tela` | retrato da tela: cada botão/campo com um número (`@e12`), ou o texto da página | olhar |
| `foto_tela` | foto da conta | olhar |
| `rolar`, `esperar_texto` | rolar listas; esperar um texto aparecer | olhar |
| `clicar`, `preencher`, `tecla` | como uma pessoa; cada ação devolve o que mudou na tela | tudo |
| `executar_js` | JavaScript na página, para o que as outras não cobrem | tudo |
| `enviar_jogo` | pedido cru ao jogo; bloqueia gastar diamantes, vender/descartar, mercado de jogadores e "Desistir" | tudo |
| `plano_piloto` | troca o plano do piloto (vale para todas as contas) | tudo em todas |
| `registro_acoes` | o que as IAs e o piloto fizeram | — |

**Conectar:** a janela mostra o trecho pronto para Claude Code (inclusive o do Orca), Claude Desktop, Cursor,
VS Code, Gemini CLI, Codex, LM Studio e para qualquer outra coisa pela API HTTP (`/api/ferramentas`). Claude Code:

```
claude mcp add --transport http pokeidle http://127.0.0.1:47615/mcp --header "Authorization: Bearer <token>"
```

As IAs que só abrem MCP como programa usam a ponte `mcp/pokeidle-mcp.js` (precisa do Node), que acha o endereço e
o token sozinha.

**Segurança:** permissão por conta (nada / só olhar / atalhos / tudo), botão **Pausar IA** (todas só olhando, o
gerente para; o piloto não é IA e continua), e o registro de cada ação (`acoes.log` na pasta de dados), com quem
pediu. As ações também aparecem no cabeçalho da conta enquanto acontecem.

## Para desenvolvedores

```
npm install
npm start          # abre o app
npm test           # testes unitários (layout, config, zip, MCP, espelho do jogo, atalhos, piloto, gerente, login Google)
```

Autotestes que abrem o app de verdade, com uma pasta de dados separada:

```
set DECK_DATA_DIR=%TEMP%\deck-teste
set DECK_SELFTEST=smoke & npm start   # injeção nos jogos e relatório
set DECK_SELFTEST=perf  & npm start   # 4 contas: consumo em grade, ampliada e minimizado
set DECK_SELFTEST=ui    & npm start   # abre as janelas de recompra e IA e procura erros
set DECK_SELFTEST=shot  & npm start   # salva fotos da barra, da janela IA e de cada conta (shot-*.png)
set DECK_SELFTEST=google & npm start  # clica em "Login com Google": abre o Chrome comum e entrega a sessão à conta
set DECK_QUIT_AFTER=30 & npm start   # uso normal, fecha sozinho depois de 30 s
```

O resultado fica em `%DECK_DATA_DIR%\selftest-<fase>.json`.

Estrutura: `src/main` (processo principal: deck, automações, economia, menus), `src/main/control` (servidor
MCP/HTTP, ferramentas, atalhos do jogo, piloto automático, gerente IA, permissões), `src/preload` (pontes),
`src/inject` (scripts que rodam na página do jogo, inclusive o espelho do estado em `control.js`), `src/ui`
(janelas), `mcp/` (ponte MCP por stdio).
