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

## M5 Passada B — o que ficou aberto
Integração de 2026-12-02 (marinha, rotas marítimas, IA naval, economia naval, criar civilização, interface e mapa naval, Enciclopédia). tsc e eslint sem erros; selftests da economia (inclusive o novo `selftest-naval`) e das Ideias passam. Corrigido na integração: o gancho `chargeGoods` da marinha mandava um objeto `{bem: qtd}` para a economia, que espera uma lista `[{good, qty}]` — a madeira dos navios e da manutenção saía **de graça** sem aviso; agora converte, manda o porto (`ordem`) ou a manutenção (`manutencao`) e só aceita entrega completa. Os ganchos `granaryTake/granaryGive` (carga da frota) não estavam ligados; agora usam `celeiroTake/celeiroPut`, então carregar a frota tira de verdade do celeiro.
- Fotografado (desktop 1600×900): Criar civilização (abas Campo, Símbolo, Reino), cartão da frota (casco, desgaste, porão, navios) e insígnias coloridas das frotas, usando as frotas de demonstração `?navyfake=1`. Corrigido: a tela de título rolava 151 px ao abrir Criar civilização (cabeçalho cortado; agora `overflow: clip`) e `?navyfake` não aparecia na loja de frotas quando o snapshot mandava lista vazia. Ainda **sem foto**: loja de navios na cidade, botão Embarcar com tropas reais, aviso "Mar fechado", frotas reais da IA (num jogo novo a IA só tem navios depois de ~200 anos), celular paisagem.
- Correções de 2026-12-02 (depois da Passada B): Barco a Remo só na costa (frota mista é barrada no mar aberto com aviso; botões separar ⇱ e juntar), cidade inicial aparece na economia desde o dia 0, bandos e vizinhos visíveis contam como descobertos ao nascer, rota do jogador contorna fronteira fechada (`probeBorderRoute`: 40 tentativas, 0 cruzam). **Aberto:** rotas da IA (planejador preguiçoso) ainda não desviam de fronteira fechada; a linha suavizada da prévia pode raspar a borda de um reino fechado.
- Guerra pelo mar **ligada** (`seaWars: true`; a IA declara a reinos que alcança por mar com `ai.seaReach`). O jogador ainda só declara a vizinhos ou reinos alcançáveis por terra.
- Desenho a confirmar: Barco a Remo só navega na costa (não em mar aberto) — `shipRouteOpts` em `war/seaPath.ts`.
- Galé Grande pede Galé + Ferro e Nau à Vela pede Vela (catálogo das Ideias desbloqueia as duas).
- A IA não constrói Estaleiro fora da capital (`econ.orderEstaleiro` existe mas a IA naval não chama), então quase não há Galé Grande/Nau da IA.
- A IA não procura batalha naval, não devolve estoque ao celeiro; o reino delegado do jogador e o bot não usam marinha.
- Frotas estrangeiras não passam pela névoa (o snapshot manda todas as frotas).
- Embarcar uma hoste que o Lume segue dispara `armyGone` e o vínculo do herói se perde.
- O aviso "Mar fechado" do cursor depende de `window.__topkingsNavy` (ligação frágil entre NavyHud e o mapa) e não pergunta ao worker; a rota recusada só aparece depois da ordem.
- Interface sem fundir/dividir frotas (o motor tem `mergeFleets`/`splitFleet`). Frota e exército podem ter o mesmo id no `ctx.picks`; o toque escolhe o exército.
- Sem sons próprios da marinha, sem fumaça/faíscas na batalha naval; os shaders dos navios compilam na primeira frota (possível engasgo único).
- A cor escolhida em Criar civilização pode ser deslocada pelo contraste com vizinhos no mapa.
- Rotas longas: a IA naval pode replanejar rotas longas com frequência (primeira rota Lisboa→Mumbai ~22 ms; depois cache).
- **Desempenho** (otimizado depois da integração): 300 anos 0,51–0,54 ms/dia (Passada A: 0,67–0,77), `war.daily` 0,12–0,13 ms, `crown.monthly` p95 1,8–2,2 e pico 5,6–7,2 ms (era 316 ms: buscas de rota marítima impossíveis iam até o teto; agora a água conectada é pré-calculada por modo de navio, falhas ficam em cache e mares fechados são testados antes). Ainda acima das metas M2a (0,42 ms/dia; `war.daily` 0,015). No fim do jogo `war.daily` ~0,3 ms: mais hostes por guerras além-mar e o desgaste diário de ~200 frotas (amortizar exige um contador de revisão das cidades). Economia 0,08–0,12 ms/dia (meta 0,06).
- **Verificação final (1000 anos, A7F3, bot):** DETERMINISM OK, REPLAY OK, RESUME OK (800 anos idênticos depois de carregar em 3800 a.S.). 1508 guerras reais, ~1,0 ms/dia com dois sims em paralelo (0,92 sozinho; a Passada A media 0,67–0,77 sem marinha), `crown.monthly` pico 8,6–11 ms.
- **RESUME corrigido**: um jogo carregado divergia do ininterrupto (bug latente da M4, não da marinha). Quando um reino morria, a Feira continuava contando a população dele até a reconstrução mensal; o jogo carregado já o descartava. Agora a rede de Feiras religa os reinos logo depois da compactação anual e quando um reino é criado (`economy/market.ts relink`). Sem mudança no formato do save. Os checksums de jogos antigos mudam a partir do primeiro reino morto numa Feira.
- Contadores de depuração `navyStats` (construídos, afundados, dias de batalha) em `war/naval.ts`: não são estado nem entram no save.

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

- 2026-12-02 (tribos): bando-jogador não tem botão para recrutar Guerreiros no acampamento (o jogador vira tribo na cerimônia, então quase nunca é bando). Remapeamento de jazidas ao carregar não filtra território (a produção zera mesmo assim).
- 2026-12-03 (Teia de Comércio, UI): modo de mapa Teia, aba Rotas, De → Para nos tratados, caixa Usar estoque nacional e bloco de centralidade da feira escritos sem navegador: falta conferir na tela (desktop e celular paisagem). A prévia de frete e de estoque nacional na UI é aproximada (celeiros a cada ~10 dias; km pela linha `ownKm` da teia: entre duas feiras estrangeiras sem linha própria não há prévia). (O texto de recusa do limite de rotas já é próprio: "Limite de 12 Rotas da Coroa alcançado".)
- 2026-12-03 (Teia de Comércio): o **cerco** ainda não fecha ligações da teia (o gancho `besieged` do `FeiraNetHost` não está ligado no index; só a guerra fecha). O GDD §6d pede guerra **ou cerco**; a Enciclopédia e as dicas falam só da guerra até isso ser ligado.
- **Desempenho da economia (2026-12-03):** o assert M4 do `npm run sim --verify` (≤ 0,08 ms/dia) já falhava antes da Teia (0,137 em 400 anos); com a Teia fica em 0,10–0,13 em 300 anos. Otimizar o núcleo da economia numa passada própria. Com uma feira por povo (Vila+, ~265 feiras) a economia subiu mais ~0,03 ms/dia (0,145–0,156) e a simulação inteira fica em 0,41–0,44 ms/dia contra o orçamento de 0,42 (2 de 3 rodadas passam um pouco).
- **Tratados da IA mais raros:** com frete pago pelo importador, a IA assinou 18 tratados em 300 anos (antes 102). Rever o equilíbrio depois de jogar.
- **Cerco ainda não fecha trechos da Teia** (só a guerra fecha).

## 2026-12-04 — clareza de guerra e início

- **Perf:** depois das bordas fixas, da Teia densa e dos reinos do início, o `--verify` de 300 anos mede ~0,76–0,85 ms/dia (antes dos reinos do início: ~0,55–0,67) (orçamento 0,42); Feira net ~0,13 ms/dia. Precisa de uma passada de perf (Teia e campo de influência).
- **Conquista de cidade não verificada em jogo:** o fluxo é cerco → cidade ocupada → paz com "Ceder o ocupado" (cidades e terras ocupadas passam ao vencedor). Testar numa guerra real do jogador.
- **Exploradores da IA:** conferir em jogo longo se aparecem e se o número de batedores perdidos é razoável.
- **Placa da capital logo após fundar:** num jogo novo, a placa da capital do jogador (Vila no litoral) não apareceu logo depois do "Nasce um povo"; depois de recarregar o jogo ela aparece. Investigar a ordem nomes/placas no primeiro snapshot após a promoção.
