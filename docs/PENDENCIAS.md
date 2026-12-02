# Pendências abertas (atualizado em 2026-12-02, depois da M4)

Lista viva do que ficou aberto depois dos sprints da M2 e da M3. Entra na próxima passada antes de qualquer fase nova, salvo pedido do usuário.

## Desempenho (simulação) — números da M4, A7F3, 1000 anos, máquina ociosa
- Total **0,34–0,39 ms/dia** (meta ≤ 0,42 ✔). `war.monthly` p95 0,07 ✔; `crown.monthly` (só coroa+IA) p95 1,1–1,3 (meta ≤ 1,5 ✔, média ≤ 1 ✔); `society.yearly` já amortizado por mês.
- **Economia 0,062–0,070 ms/dia** (meta ≤ 0,06; falha > 0,08). Precisa de trabalho estrutural: Feiras (0,021) e meses dos reinos (0,016) — tirar a reconstrução anual das Feiras do passo diário, meses da IA menos frequentes.
- `crown.daily` média ~0,007 (meta ≤ 0,005); `war.daily` média ~0,023 (meta ≤ 0,015).
- Fé + Ideias mensal: média ~0,7 ms, p95 ~1,9 (medido à parte desde a M4).
- Tick de influência p95 ~1,26 (meta ≤ 1,2); snapshot p95 ~3,4 (meta ≤ 3,5, no limite).
- Asserts de tempo do checkpoint (passo ≤ 10 ms) falham com a máquina ocupada; passam ociosa.

## M4 — O Mercado (o que ficou aberto)
- Primeira guerra da dinastia em 107,5 anos no A7F3 (meta < 100): o primeiro vizinho tribo+ só surge aos 106,5 anos — precisa de regra nova no GDD.
- Saves da M4 anteriores ao codec v4 da economia são descartados (mundo novo); saves de antes da M4 seguem como antes.
- Tesouro dos reinos ricos ainda cresce (ano 1000: mediana 905, p90 4015, máx 18 415); aceitável, mas vale revisar a corte e o investimento da IA.
- Receita de "Bens" (imposto sobre venda) do jogador é pequena no começo; conferir no jogo longo.
- Travadas de zoom: pior quadro ~28–34 ms com o jogo quente; o primeiro quadro depois de carregar ainda pode passar de 200 ms (aquecimento de shaders). Não medido num Chrome com GPU real nem no celular.
- Prints do mapa às vezes pegam cartas/avisos novos e iluminação noturna; a pilha de cartas no canto não foi feita.
- M4-SPEC §5 ainda descreve Feiras por reino; o jogo usa Feiras entre reinos.
- Selftests da economia: `node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-{core,data,fiscal,market,baseline}.ts`.

## M5 Passada A — o que ficou aberto
Integração de 2026-12-02. tsc e eslint sem erros; selftests da economia e das Ideias passam (o `selftest-baseline` falha só no tempo, 21 µs/dia contra 20, com a máquina carregada). Corrigido na integração: o replay do bot divergia desde o 1º ano (o bot escolhia a pesquisa do jogador fora do log de ordens; agora manda uma ordem `research` registrada); a retomada de save divergia depois de alianças (o contador de guerras por reino era recontado errado ao carregar guerras com vários membros por lado); o orçamento padrão de 60% deixava toda tropa amarela (faixas agora: < 30% vermelho, < 50% amarelo); "Pesquisa concluída" vai para a Crônica; botão Pesquisa abre a árvore; rótulos Manutenção e Educação no Orçamento; Enciclopédia ganhou "Nomes e títulos" e "Placas de cidade".
- Fotografado no jogo real (1600×900, ~110 anos): barra de botões, avisos como ícones, Ranking, modal de evento, árvore de pesquisa, Diplomacia, Orçamento, Enciclopédia e Tutorial. **Falta foto**: janela única da cidade, carta diplomática de um reino, painel de unidades com grupos, barras de desgaste no mapa real, celular paisagem.
- Eventos de decisão chegam com frequência no começo e pausam o jogo várias vezes por década: revisar o ritmo.
- **Desempenho** (1000 anos A7F3, máquina ociosa, depois da otimização): total **0,67–0,77 ms/dia** (meta 0,42; antes da otimização 1,16). `war.daily` 0,12 (p95 0,18), `war.monthly` p95 0,39; `crown.monthly` média 1,36 p95 2,9 (relações, estratégia da IA, fases do reino); Fé+Ideias mensal média 1,25 p95 6,7; economia 0,085–0,096 (falha > 0,08). Próximo passo: espalhar relações e ranking por reino ao longo dos meses, dividir as fases de `crown/realm.ts`, rotas (`planFor`), pesquisa anual da difusão. Determinismo e replay OK; 1112 guerras reais, 1271 batalhas, 419 colônias, 0 fomes.
- Retomada de save: corrigida e conferida por 800 dias após 200 anos (`scripts/sim/probeResume.ts 73000`); ver o resultado do `--save-at 3800 --resume` desta integração.
- O botão antigo do Livro de Contas (`ledgerBtn`) foi removido; as cartas pendentes de tratado ainda não têm selo no botão novo da barra.
- A CivCard ainda abre junto com a carta diplomática ao clicar num reino estrangeiro.
- Fila de construção sem botão de cancelar; carta diplomática sem atalho "Propor comércio".
- Colonos não consomem comida de verdade por mês (só mostrado); cavaleiros não gastam cavalos; soldo das unidades não é lançado como "soldo" no Orçamento.
- Marinha, navios, portos compartilhados e a nota de marinha no Ranking ficam para a Passada B (`portShare` existe só como tipo).
- Ranking: padrão de vida usa legitimidade e coesão como substituto; o ranking fica vazio até um mês depois de carregar um save.
- Enviados são grátis.
- Névoa: a visão de 300 km da tela pode mostrar reinos que o jogador ainda não "conhece" (o contato de fronteira só alcança ~150 km). Sem som ao descobrir um reino.
- Placas de cidade não desviam dos nomes de reino nem da interface, e não têm som.
- Bandeiras: bichos "deitados" e cenas "bicho diante de árvore" leem mal; algumas variantes de nó parecem iguais. No mapa o shader desenha só a silhueta antiga, não o símbolo novo.
- Reinos distantes (tier 0 da economia) não recebem os efeitos de construção e educação do Orçamento.
- O motor ainda aceita a ordem antiga `raiseArmy` (o bot usa); só a interface deixou de oferecer.

## Visual
- **Mapa Fé** quase vazio no começo, sob o mar de nuvens.
- **Frentes de Ideias** desenhadas como anéis pequenos por cima do mar de nuvens (terra não explorada): devem respeitar a névoa e ter um visual mais bonito.
- Neve de inverno nas latitudes altas: não feita.
- Muralhas sob cerco (rachaduras, queda, troca de bandeira), ocupação hachurada e anel de tendas: nunca conferidos na tela com o jogo rodando.
- Letra capitular come a primeira letra de alguns títulos de cartão ("Roloko" em vez de "Droloko", "Nume se cala").
- Nuvens cobrindo terra no sul em zoom próximo (300–700 km): não reproduzido.

## Som
- Som da Elipse não feito; sons novos da M3 (Cisma, era, cartas, momentos do Lume) não foram ouvidos/avaliados.

## Jogo / simulação
- Cartão da hoste com suprimento e estação: nunca visto na tela.
- Carta real da IA aberta na tela não foi fotografada (só com dados de teste); as cartas reais chegam na Crônica.
- Primeira guerra da dinastia > 100 anos no mundo 0001 (134,6 anos).
- Cidades muradas caem pouco (a maioria dos cercos tomados é de aldeias).
- Bônus de área de controle do herói (`zocKm`) não aplicado.
- Rascunho domado como guardião não tem comportamento.
- Relicário não confere templo; túmulo não fica preso a um assentamento.
- Caça de Rascunho é uma rolagem instantânea, sem cartão de batalha.
- Regra de perda na montanha (0,4% de homens por dia) proposta por agente e já no jogo: aguarda aprovação do usuário.
- Atalho `?silence=1` e devScenario só em desenvolvimento (confirmado); `?m3fake` agora também só em desenvolvimento.

## Verificação que falta
- Teste longo: 3 mundos × 4000 anos com o bot, após as mudanças da M3.
- Partida de 1000 anos no celular com retomadas pelo "Continuar".
- APK Android (`releases/tag/android-latest`): gerado pelo GitHub Actions, **não instalado nem testado** num aparelho.
- Desempenho de render no celular (fps) não medido desde a M2.
