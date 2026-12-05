# Pendências abertas (atualizado em 2026-12-04, depois de §6f Território das cidades e Revolta)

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

- **Perf:** depois das bordas fixas, da Teia densa e dos reinos do início, o `--verify` de 300 anos media ~0,76–0,85 ms/dia (orçamento 0,42); Feira net ~0,13 ms/dia. Passada de perf feita em §6f (abaixo): bot 300 anos ~0,55 ms/dia; a Teia segue aberta.
- **Conquista de cidade não verificada em jogo:** desde §6f o fluxo é cerco → cidade ocupada **com todo o território** → paz com "Ceder o ocupado" (só cidades, cada uma com a sua terra; a cessão de células ocupadas de §6e saiu). No sim (bot, 300 anos) 405 cercos tomados e 71 pazes de cessão, sem erro; falta testar numa guerra real do jogador, na tela.
- ~~**Exploradores da IA**~~ **conferido no sim** (bot, A7F3, 300 anos): a IA manda exploradores (~4,7 mil ordens; 12–13 no campo a cada momento). Corrigido: eles só davam meia-volta ao chegar no próximo ponto (pernas de 220–540 km) e **4 em 10 se perdiam** pelo desgaste; agora voltam quando caem abaixo de 60% da força (checado a cada 5 dias) e as perdas caíram para ~1 em 75. Para o custo: um a cada ~6 anos por reino (era 3), no máximo 12 grupos da IA no mundo e pernas de 180–400 km (eles faziam 3/4 de todo o planejamento de rotas da IA). Linha nova no relatório do `npm run sim` (exploradores e fila de planejamento).
- ~~**Placa da capital logo após fundar**~~ **corrigido:** os nomes das cidades chegam ao mapa como deltas e as camadas do mapa carregam uma a uma; a camada das placas, criada depois do primeiro snapshot (o único com a lista inteira), nunca soube o nome do acampamento que virou capital. Agora o `WorldRenderer` guarda todos os nomes e reenvia a lista inteira no primeiro snapshot depois de cada camada nova; nomes de snapshots pulados são somados (`mergeOneShots`), e a promoção bando → tribo reenvia o nome da capital. Falta ver na tela num jogo novo.

## 2026-12-04 — §6f Território das cidades e Revolta (o que ficou aberto)

- **Visto na tela (desktop e celular paisagem):** Ver área (território + círculo de 100 km), colono selecionado (zonas vermelhas, círculo do colono vermelho/dourado, Prévia da fundação, Colonizar recusado com motivo), mapa Revolta com legenda e % nas placas, faixa Revolta do cartão da cidade com motivos; a legenda da Revolta ficou compacta em telas baixas. **Ainda não visto:** território da cidade e **Ver área** (contorno, círculo de 100 km, anéis das jazidas, pílula ✕ Fechar), colono selecionado (círculos vermelhos de 100 km, prévia da divisão, quadro **Prévia da fundação**, dica do cursor, botão Colonizar recusado), ícones de tocha nas placas, **mapa Revolta** e a sua legenda, faixa **Revolta** do cartão da cidade (motivos, chave de alívio, chips), avisos "Cresce a revolta" / "Levante iminente", linha pontilhada entre as suas cidades no mapa Reinos.
- **Equilíbrio da revolta:** a lealdade de equilíbrio subiu de 60 para 75 (uma cidade calma fica perto de 25–35% de revolta, verde, em vez de ~48%) e a independência colonial por sorteio anual foi desligada (o levante a substitui; a concessão pelo jogador continua). Bot de 300 anos depois disso: **349 levantes** (241 esmagados, 108 vencidos); antes ~400–535 (cerca de metade das guerras declaradas), ~3/4 esmagados. O motivo mais pesado nas cidades críticas é a terra fragmentada/pólis (+55 pontos), depois a distância (+23). Ajustes em `society/tuning.ts` (`RISE_MONTHS` 60, `CALM_YEARS` 20, termos de pólis). `TK_REVOLT_DIAG=1 npm run sim …` imprime o histograma.
- **Equilíbrio do território:** territórios pequenos (raio pela raiz da população) cortavam a população rural; `RURAL_PEOPLE` subiu de 3500 para 14000 (população mundial em 300 anos ~32 mi, antes ~39 mi). Com 100 km entre cidades há bem menos reinos grandes no ano 3700 (12–17 contra ~25 antes) porque os reinos raramente se tocam. Precisa de uma passada de equilíbrio.
- Povos que chegam e se juntam a um reino pela borda ficam fora da regra dos 100 km.
- Jazidas dentro do território mas além de 100 km da cidade não são usadas (o cache de jazidas por lote, 6 por lote, é fixo e não olha o território); só cidades acima de ~20 mil têm terra assim.
- A Casa do Governador não tem miniatura no mapa (modelo "governor" sem kit); reinos distantes agregados (tier 0) não têm lotes, então não constroem Casas.
- O dono só liberta uma cidade ocupada parando uma hoste sobre ela sem inimigo por perto; não há cerco da própria cidade.
- Numa guerra de independência distante (sem hostes no mapa) a coroa esmaga o levante por sorteio mensal.
- Os dois maiores motivos de revolta de cada placa ficam vazios logo depois de carregar um save, até o mês seguinte.
- **Desempenho (A7F3, 300 anos, máquina ociosa), antes → depois desta passada:**
  - Sem dinastia: 0,226 → **0,215 ms/dia** (meta 0,42 ✔), mesmo checksum (`b94b6db0`); snapshot p95 2,24 → 1,60 ms.
  - Com o bot: 0,66 → **0,54–0,56 ms/dia** (meta 0,42 ✘). `war.daily` 0,28 → 0,19–0,20 (meta 0,015 ✘); snapshot p95 4,8 → 3,6 (meta 3,5, no limite); tick de influência p95 0,46 ✔.
  - O que mudou: (1) o desvio de fronteira das rotas do jogador/bot inundava a região inteira antes de falhar (~51 milhões de passos em 150 anos, metade do tempo do bot); agora uma inundação curta das duas pontas prova "sem caminho" antes do A* — **mesmo resultado** (checksum igual com e sem a mudança), 150 anos do bot 0,52 → 0,27 ms/dia; (2) exploradores da IA (acima); (3) a máscara "visto" das hostes no snapshot usa os territórios das cidades do jogador em vez de varrer as 512 mil células; (4) a camada de território do snapshot só passa pelas células jogáveis.
  - **Economia ainda falha:** 0,10–0,13 ms/dia (meta 0,06; falha > 0,08), quase toda na **rede de Feiras** (0,074 sem dinastia; 0,087–0,105 com o bot no último ano): `nodeCycle` + `feiraMonth` por feira e por mês, e a reconstrução anual. Precisa de trabalho estrutural (feiras pequenas e distantes a cada 2–3 ciclos, pular feiras sem mudança de estoque/preço).
  - Ainda caros com o bot: planejamento de rotas da IA (hostes e exploradores, ~60 milhões de passos em 300 anos), desgaste diário das frotas (`naval.wear`), `unitsDay`, o crescimento mensal dos territórios (`territoryMonth`, ~2% do tempo) e o campo de influência, que ainda roda sobre o interior dos reinos assentados mesmo sem poder mudar de dono.
  - Verificação: `--crown bot --verify` 80 anos (determinismo e replay) OK; `--save-at 3940 --resume` com `TOPKINGS_STRICT_RESTORE=1` OK; selftests da economia OK.
- **Verificação final (2026-12-04):** `--crown bot --verify` de 300 anos: DETERMINISM e REPLAY OK; 0,54–0,60 ms/dia; economia 0,13–0,14 ms/dia (falha); vivos no fim: 24 bandos, 80 tribos, 280 chefias, **15 reinos** (antes ~42: com 100 km entre cidades os reinos crescem menos — **resolvido em §6g**: estágios pela população total, Chefia 30 mil / Reino 110 mil → 40 reinos em 300 anos, DETERMINISM e REPLAY OK); exploradores da IA ~3,9 mil ordens, 44 perdidos.

## 2026-12-04 — §6h Filas à vista e correções (o que ficou aberto)

- **Feito:** medalhão de fila de unidades/navios ao lado da placa; painel **Obras** com progresso real e prazo; motivo da jazida vindo da própria simulação ("já é explorada por <cidade>", lista calculada na hora para cidade recém-fundada); geografia de cidade-estado sem punir costa reta; guarnição lida na hora (vale com o jogo pausado); fileira de avisos do tamanho da tela (19 a 1600 px, 4 no celular deitado).
- **Verificação:** `--crown bot --verify` 300 anos: DETERMINISM e REPLAY OK; 41 reinos, 290 chefias; 102 levantes (65 esmagados, 37 vitoriosos); 0,61 ms/dia; economia 0,14 ms/dia (ainda falha, rede de Feiras).
- **Aberto:** a causa exata do caso de Lupi (sal a 97 km "ao alcance" mas obra recusada) não foi reproduzida sem a tela; agora o cartão mostra o mesmo veredito da ordem, então não pode mais contradizer. O medalhão de fila só aparece para cidades suas; filas da IA não são mostradas. O painel Obras não mostra obras de artesãos e letrados (só lotes).

## 2026-12-04 (tarde) — Avisos do que se vê, comida sustenta gente, cartão da feira

- **Feito:** avisos e sons só do que o jogador vê (nuvens + povos conhecidos; fenômenos do céu e das eras para todos); piso de população pela comida da própria cidade em reinos detalhados (as aldeias iniciais de 1.200 em terra pobre não encolhem mais com celeiro cheio); clique na região de uma feira (modo Feiras) abre o cartão dela na página **Estoque**, com a mesma tabela do estoque nacional (componente único `StockTable`); ordens do bot de teste agora rodam `afterOrder` como no replay (o bot e o replay divergiam em quem conhece quem desde o dia 1, sem o checksum ver).
- **Verificação:** `--crown bot --verify` 300 anos: DETERMINISM e REPLAY OK; 41 reinos, 283 chefias; 123 levantes; 0,57–0,63 ms/dia.
- **Aberto:**
  - As aldeias que já encolheram (≈950) voltam a crescer devagar (≈0,3–0,5% ao ano com sobra de comida); não há "devolução" da gente perdida.
  - A Crônica ainda lista acontecimentos sob as nuvens (só avisos e sons foram filtrados).
  - Os conjuntos de "quem conhece quem" não entram no checksum anual (foi por isso que a divergência do bot passou despercebida); somar isso mudaria todos os checksums.
  - O clique na região da feira só abre o cartão no modo de mapa **Feiras** (nos outros modos o clique em terra própria abre o cartão do reino). A tendência da feira só começa a contar quando o jogo abre (o sim manda histórico só do reino inteiro).
  - Feira estrangeira: só o mercado (oferta/demanda), sem produção/consumo.

## 2026-12-04 (noite) — Fundar na margem de rio

- **Feito:** no Ermo do deserto, a faixa de 2 células de um rio (nível 4+) deixa de ser Ermo (o rio da simulação corre 1–2 células fora do desenhado); a guarda de 260 km dos Rascunhos não cobre a margem de grande rio (nível 6+, 2 células) a mais de 120 km; recusa separada em água/gelo, Ermo e guarda (com nome e distância), já na ordem de Mover; a dica do cursor usa a mesma máscara da simulação (enviada uma vez ao abrir o mundo); a máscara se refaz dos Rascunhos do save ao carregar.
- **Verificação:** 300 anos `--crown bot --verify`: DETERMINISM e REPLAY OK (37 reinos); save/resume estrito OK; 12 seeds sondadas na margem do Nilo 24–31°N sem recusa.
- **Aberto:**
  - Lago Nasser (22,6–23,9°N): o raster do sim não tem rio nem lago ali, então a margem oeste do lago desenhado ainda é Ermo.
  - ~~As zonas vermelhas de "não fundar" não desenham Ermo nem guarda~~ — resolvido em 2026-12-05: com o colono selecionado a terra fica verde/amarela/vermelha (Ermo, guarda, gelo e terra de outro reino em vermelho). Visto com colono simulado no mapa; a cor só aparece na terra já revelada (as nuvens cobrem o resto).
  - Os Rascunhos do Saara mudam de lugar em mundos novos (o Ermo encolheu 106 células); saves antigos mantêm os seus.
  - `blockedByRascunho` ficou sem uso.

## 2026-12-05 — Aldeia no Nilo com a terra toda riscada

- **Feito:** causa: a "Terra ao redor" só era calculada quando a economia adotava a vaga da cidade (primeiro mês dela); antes disso o cartão e a IA liam a vaga vazia (0% em tudo, ou NaN numa vaga além da capacidade) ou os bytes da cidade anterior. Agora a cidade não adotada tem a terra calculada na hora (`areaView`, só leitura); `canStart` da IA usa a mesma conta. A cor de fundar e a dica do cursor leem `landCampos` (Campos da aldeia, regra da economia): verde exige Campos > 0 e a dica mostra o %.
- **Aberto:** `landCampos` usa o Saara Verde do momento em que o mundo foi enviado (muda de era sem reenviar); a lista de jazidas da IA para uma cidade ainda não adotada continua vazia até o primeiro mês dela.

## 2026-12-05 — A IA que não colonizava

- **Feito (GDD §6h.1 "A IA coloniza"):** diagnóstico no bot de 300 anos: 85% das decisões anuais de colonizar paravam em "não é vizinho de marcha do jogador"; dos sorteios que passavam, ~75% não achavam lugar (anel de 3–6 células já coberto pelos 100 km das próprias cidades); `eco.colonists` contava exploradores, então um batedor em campo travava a colonização; e uma coluna recusada na chegada ficava parada para sempre bloqueando o reino. Dos 1.373 planos de colono, a maior parte eram colonos da marinha andando até o porto (cada parada tentava fundar e era recusada por estar a menos de 100 km). Agora todo reino da IA coloniza (chance anual por estágio × temperamento, travas de fome, Tesouro, revolta, guerra e capacidade), o lugar é terra verde a até ~390 km conferida com a checagem da ordem, e coluna parada procura outro lugar ou volta para casa. Mesmo código-base, sim A7F3 300 anos: colônias 142 → **834**; planos de colono 1.472 → 1.804 (trabalho 1.479k → 2.094k); vivos ao fim band/tribe/chiefdom/kingdom/empire 26/48/275/40/2 → 24/58/281/**48**/1; assentamentos por estágio [685,1018,341,21,13] → [804,1363,357,36,21]. DETERMINISM e REPLAY OK. O harness imprime a linha "AI colonos".
- **Feito (revisão):** a IA também pula terra com Campos 0% (mesma `areaPotentials` de estágio 1 do `landCampos`, com o verde do Saara tomado como 0, só mais cauteloso); chances baixadas para 2,5/4/5%. Sim A7F3 300 anos: colônias 778, vivos 34/44/280/**47**/2, assentamentos [801,1328,355,46,15], planos de colono 1.706 (trabalho 2.029k); "AI colonos": 1.936 sorteios, 627 colunas (0 recusadas), sem Vila 380, sem terra verde 929. Mesmo código-base com a colonização da IA zerada: 43 reinos e 1 império, colônias 174. DETERMINISM e REPLAY OK. GDD §6g agora aceita ~45–50 reinos.
- **Aberto:** a escolha do lugar não sabe se há caminho por terra (uma rota impossível só é trocada no ano seguinte); o "trabalho" dos exploradores da IA varia muito entre execuções (32k–119k mil) por causa da caça a povos que nunca se alcançam (o mesmo par sai 150–200 vezes em 300 anos), não da colonização; ~47 reinos aos 300 anos: baixar a chance para 2,5/4/5% ou tirar a folga de capacidade (testado: 49) quase não mexe, quem pesa é a gente a mais das colônias; o `M4 economy` ms/dia já falhava antes (0,168 → 0,178).

## 2026-12-05 — A IA não explorava (exploradores que o jogador nunca via)

- **Diagnóstico (bot, A7F3, 300 anos, contadores temporários):** a IA construía e movia exploradores e eles revelavam de fato (conhecer povos é o que a IA ganha; ela não tem névoa por célula), mas: só chefia ou acima, um a cada ~6 anos e **no máximo 12 grupos da IA no mundo** — média de ~2 em campo no 1º século e ~10 depois, para ~400 povos; destinos sorteados ao acaso, **~3,9 mil povos conhecidos em 31,6 mil pernas** (1 a cada 8), e 32 milhões de passos de rota (mais que as hostes). Não havia repetição inútil de planos (34 mil planos ≈ pernas), só pernas sem propósito. Para o jogador, um grupo raro passar perto das suas terras era sorte.
- **Feito (GDD §6h.1):** tribo ou acima, uma checagem por ano: se há povo desconhecido com cidade a até 900 km da capital, na mesma terra firme, encomenda explorador (1 em campo; reinos e impérios 2; 32 da IA no mundo); pernas de 150–350 km rumo à cidade desconhecida mais próxima; volta e se dissolve quando não resta ninguém, abaixo de 60% ou após 4 anos; preso fora de casa sem caminho, se perde. Hostes e colonos planejam antes dos exploradores quando o orçamento de rotas está baixo. Com alcance de 1.400 km quase todos voltavam desfalcados antes de chegar (testado e descartado).
- **Depois (mesma semente, sem `--verify`):** ~4,5 em campo no 1º século, ~25–28 depois (antes ~2 / ~10); **~6,9 mil povos conhecidos pelos exploradores** (antes ~3,9 mil); 11,2 mil encomendas; 35,6 mil planos e 48,7 milhões de passos (antes 34 mil / 32,4 milhões); 0,69 ms/dia contra 0,66; war.monthly p95 0,75 ms (antes 0,48). `--verify` com o código de todos: DETERMINISM e REPLAY OK.
- **Aberto:** exploradores da IA não embarcam (ilhas e outro continente ficam para tratados/guerra/mar); não visto na tela ainda um explorador da IA chegando às terras do jogador; o custo de rota dos exploradores ainda é o maior da fila da IA.

## 2026-12-05 — Mapa conhecido da IA (explorar para compartilhar mapas e decidir onde colonizar)

- **Feito (GDD §6h.1 "Mapa conhecido da IA", §6c):** cada povo tem um mapa conhecido de 1 bit por bloco de 4×4 células (~156 km; 4 KB por povo, ~1,6–1,8 MB na memória para ~400–450 povos), em `world/fog.ts` (FogKnowledge: `knowsLand`, `landMap`, `shareLand`, `landGain`, pedido de terra `wishLand`/`landWish`). Nasce da cópia do mapa do povo-mãe + 220 km em volta das cidades; cresce com a visão das unidades (`revealAround`, + 60 km de folga), anualmente com território e cidades, com as cidades de quem se revela (tratado/guerra) e com o compartilhar mapas (união na assinatura e 1×/ano por par). `colonySite` só pesa blocos conhecidos; sem lugar verde conhecido, pedido de terra de 6 anos (tentativa anual sem novo sorteio) e o explorador vai ao bloco desconhecido mais próximo dentro do anel de colônia da Vila (o mesmo `COLONY_RING` de `colonySite`, + 2 células) (cidade desconhecida só ganha se estiver a menos da metade da distância). A IA valoriza o tratado: +1 por 6 blocos de terra novos, máx. +10 (proposta, aceitação, margem do jogador). Jogador com mapas compartilhados: o mar de nuvens abre os blocos conhecidos do parceiro (`viewMask`, mesmo caminho do "tratado revela o território"); a IA ganha o mapa do jogador. Save: bloco anexado ao módulo fog (versão própria, bytes não nulos esparsos, ~30 KB aos 200 anos; o fog é gravado em fatias agora); save antigo sem o bloco carrega e semeia (cidades, território, cidades dos povos conhecidos). O harness imprime a linha "mapa:" por século.
- **Números (sim A7F3 300 anos, bot):** colônias 778 → **826**, reinos 47 → **47**, impérios 2 → 2, vivos 31/45/290/47/2, assentamentos [802,1334,369,46,23]; colunas para terra achada por explorador 85 contra 567 para terra já conhecida; pernas de explorador para terra 1,2 mil contra 74 mil para cidades; 11,6 mil exploradores encomendados (antes ~11 mil), 23 em campo ao fim; ~9,5 mil fusões de mapas (+20 mil blocos); terra conhecida média: tribo 1,3%, chefia 1,5%, reino 2,1%, império 4,2%. Perf 0,74 ms/dia (antes 0,69–0,72, mesma máquina com carga variável); war.monthly p95 0,91 ms (antes 0,75–0,93). Com a folga de 60 km também nas cidades (1ª tentativa) as colônias por exploração eram só 52 de 630: a cidade conhecia quase todo o anel de 390 km.
- **Verificado:** `--verify --save-at 3800 --resume`: DETERMINISM OK, REPLAY OK, RESUME OK (100 checksums; velocidade ×0,93); resume a 3870 depois do fog em fatias: OK (passo máx. 9,3 ms; antes 17,8 ms com o fog num pedaço só). Save antigo (checkpoint de 3800 com o bloco cortado) carregou e rodou até o fim (45 reinos, sem erro).
- **Revisão (mesmo dia):** (1) gravar um save logo após carregar um save antigo não semeia mais os mapas (o save mudava o jogo): com o mapa ainda por semear o bloco não é gravado e o resume semeia no mesmo ponto; (2) ao compartilhar mapas, as nuvens do jogador abrem sobre **todos** os blocos que o parceiro conhece (antes só os que faltavam no mapa da simulação do jogador, que é mais largo que a tela: o anel de 220 km em volta das cidades do parceiro, revelado logo antes, ficava nublado); só blocos que abriram algo vão para a UI; (3) o explorador busca terra só no anel de colônia (`COLONY_RING` em células, + 2, agora em `world/fog.ts`), não mais 480 km; (4) o valor do mapa (varredura de 4 KB) só é calculado quando pode mudar a decisão e, no cartão, só sem tratado de mapas; (5) texto do Explorador corrigido (a cidade só ganha se estiver a menos da metade da distância). Sim A7F3 300 anos bot: DETERMINISM, REPLAY e RESUME (3870) OK; colônias 803, reinos 39, impérios 1 (antes 826/47/2: variação caótica, pernas de explorador para terra 266 em vez de 1,2 mil); passo máx. do checkpoint 9,3 ms. O assert "M4 economy ms/day" falha nesta máquina (0,17 ms/dia, quase tudo "Feira net"), não mexido aqui.
- **Aberto:** não visto na tela ainda: as nuvens abrindo em blocos de ~156 km ao assinar mapas com a IA (precisa de um jogo com o tratado; os blocos são quadrados e podem parecer duros na borda da névoa: talvez suavizar a borda na renderização); o mapa do jogador que a IA recebe é o da simulação (visão das unidades + 220 km das cidades), não a névoa exata que ele vê (que inclui 300 km além da fronteira); exploradores da IA continuam sem embarcar (terra além-mar só por tratado, guerra ou mapas); a maior parte das colônias ainda vai para terra conhecida pelas próprias cidades (o anel de 120–390 km fica em boa parte dentro dos 220 km de alguma cidade do povo), então a exploração decide ~13% dos lugares; se o usuário quiser mais peso, baixar `LAND_TOWN_KM` (220) ou subir o anel; o pedido de terra é refeito muitas vezes sem achar lugar (3,7 mil tentativas anuais em 300 anos), barato mas pode virar um aviso de "sem terra" para a IA desistir mais cedo; a procedência "terra achada por explorador" (`landAiStats.scouted`, só no harness) conta só o primeiro a ver o bloco, não o que chega depois por mapas compartilhados.
