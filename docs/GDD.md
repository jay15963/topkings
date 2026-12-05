# TopKings — Game Design Document

> Título provisório. Subtítulo do protótipo: **A Era do Lume**.
> Este arquivo é a fonte da verdade do projeto. Toda decisão nova entra aqui antes de virar código.
> Última revisão: 2026-12-02.

---

## 0. Fases de desenvolvimento (o trilho)

**Barra de qualidade em todas as fases:** o jogo deve ser *magnífico* em beleza, efeitos, sons e animações. Nada é "placeholder feio": se algo entra na tela, entra bonito, animado e com som.

| Fase | Nome | Entrega | Critério de saída | Status |
|---|---|---|---|---|
| **M0** | Terra Bela | A Terra real como **Maquete Iluminada** (§9): relevo em volume pintado à mão, cores saturadas, água estilizada com espuma, rios, florestas de miniaturas por bioma e estação, Nascentes como monumentos de Lume e Veios de ouro, nuvens com sombra, dia/noite com constelações, câmera que inclina com o zoom e efeito de miniatura (tilt-shift); pan/zoom/pinça com volta ao mundo; **Astrolábio** (pausa + 5 velocidades) com calendário a.S., estações e Leis do Tempo; fila de avisos; trilha sonora e efeitos procedurais; tela de título; PWA instalável; deploy GitHub Pages | 60 fps no PC, ≥45 fps em celular intermediário; zoom do globo inteiro até ~150 km sem "pipocar" (desde a M1: ~50 km); tudo com som; quem abre diz "uau" no primeiro segundo | **concluída** (2026-11-29; polimento visual contínuo) |
| **M1** | Atlas Vivo | ~150 bandos semeados por fertilidade; campo de influência ("tinta viva") num Worker; nascimento de civs (união tribal com carimbo, secessão com rachadura, colonização da IA); nomes, bandeiras, cores OKLCH, rótulos curvos; Lume capturável e Nascentes que se esgotam; 1 Nume por civ que se divide com a língua; Ermos com Rascunhos fixos; **mar de nuvens da Iomar** do jogador (terra e mar não explorados ficam cobertos por nuvens pintadas); cidades-miniatura que crescem com a população (5 estágios); Crônica com toque-para-voar; a Lacuna crescendo no céu; fim mínimo no Ano 0 (o ouro se apaga e a cor escorre + Crônica + Legado); harness headless de tuning | 4000 a.S. → 0 inteiro na vel. 5 (~67 min) num celular sem perder ritmo, ≥30 nascimentos de civs visíveis, alguém de fora assiste 2 min e diz que "parece vivo" | **concluída** (2026-12-01; pendências menores levadas para a M2: Grécia em cidades-estado, afunilamento do Nilo, acampamento migrante visto no jogo real, pico do tick de influência) |
| **M2** | A Coroa | Jogar como dinastia; exércitos com rota/ETA/confirmação, HPA* + splines, zonas de controle, posturas; bolha e cartão de batalha com Tormenta/Tremor; cercos; ocupação hachurada; colonos; economia (Comida, Riqueza, Mão de obra, Autoridade); IA de guerra com as mesmas ordens do jogador; Profecia; Rei-Nume e Mandato; Heróis e Semideuses; caçar/domar Rascunhos; Relicários; Juramento do Silêncio | uma campanha de 1000 anos jogável de ponta a ponta no celular | **concluída** (2026-12-02; pendências levadas para a M3: picos de desempenho da coroa, muralhas que caem pouco, sons próprios dos momentos do Lume) |
| **M3** | Profundidade | Ideias como frentes (24), Escolas × Engenho × Mãos Nuas; sucessão e guerra civil, casamento e união pessoal, federações, independência colonial; panteões completos, Cisma, sincretismo, Numes Apagados; campo de Fé na GPU; suprimento, estações e atrito; Saara Verde; Minguante, Elipse, Século Calado; cinemática completa do Silêncio, Desmandato e Juízo; Livro do Silêncio com timelapse exportável; save/load; build Android | protótipo completo 4000 a.S. → Ano 0 | **em andamento** (iniciada 2026-12-02, sprint de 1 hora pedido pelo usuário) |
| **M4** | O Mercado | Economia viva de grand strategy (§6b): 30 bens, jazidas no mapa, celeiros por cidade e total do reino, lotes e construções com métodos de produção ligados às Ideias, salários e empregos, 3 camadas com cestas de consumo e padrão de vida, Feiras com preço por oferta e demanda, comércio orgânico e tratados comerciais, imposto/incentivo por bem (−500% a +500%), investimento orgânico, exército consumindo bens, Livro de Contas com muitos gráficos e modos de mapa | economia jogável e legível de ponta a ponta no PC, sem travadas; todo bem tem destino; 1000 anos determinísticos | **em andamento** (iniciada 2026-12-02 03:00, prazo 12:30) |
| **M5** | Hostes, Mar e Diplomacia | §6c: unidades construídas nas cidades (soldo + bens), exércitos que se separam/juntam e grupos no painel de unidades, suprimento por cidade e barra de desgaste, colono e explorador, névoa revelada por unidades e tratados, fronteiras fechadas, diplomacia com relações, tratados e alianças, árvore de pesquisa, orçamento por setor, ranking de potências, tooltips em camadas e Enciclopédia com Tutorial, gerador de bandeiras, nomes melhores; Passada B: marinha completa, estoque de frota e criação de civilização | as duas passadas jogáveis no PC, a IA usando tudo, 1000 anos determinísticos | **em andamento** (Passada A iniciada 2026-12-02) |

**M1 sem dinastia (decisão 2026-11-29):** na M1 o jogador ainda não governa. Ao entrar no mapa ele **escolhe um bando para acompanhar** (toque num bando; "Escolher por mim" pega o mais fértil). O **mar de nuvens** se abre sobre o que a linhagem desse bando (ele e todas as civs que descendem dele) já controlou ou avistou (~300 km além da fronteira). A câmera não é limitada pela névoa; no menu há "Revelar o mundo" (modo espectador). Na M2 o bando acompanhado vira a dinastia.

**Decisões da M2 (aprovadas pelo usuário em 2026-12-01):** as 23 decisões de `docs/M2-SPEC.md` §15 valem como GDD. Resumo: campanha de 1000 anos = jogar 1000 anos seguidos com a dinastia a partir de 4000 a.S. (modo "1000 a.S. → Ano 0" pré-assado pode vir na M2a-3); guerras com nível de detalhe (reais perto do reino do jogador, até ~45 dias de marcha; distantes resumidas como na M1); hostes por estágio: tribo 1, chefia 2, reino/império 3; bandos não guerreiam (**revista em 2026-12-01:** o bando levava 150–320 anos para virar tribo, então a cerimônia "Nasce um povo" agora **une os clãs e faz do bando escolhido uma tribo na hora** — o jogador nunca governa um bando; os bandos da IA seguem o ritmo da M1); mar só de cabotagem (~80 km da costa); ocupação hachurada até a paz, "Paz branca" ou "Ceder o ocupado", capitulação após 2 anos com placar ≥ 90, trégua de 10 anos; sem alianças nem vassalos; números iniciais da economia conforme a spec; colonos só para o jogador; dinastia mínima (Casa, governante com idade e morte, herdeiro automático, "Só assistir"); se o reino cair a dinastia segue o maior reino da linhagem, senão "Fim da linhagem"; exército = miniatura de ~3 km que cresce no máximo 1,5× a partir de 1500 km, no Atlas estandarte + placa de força; **Tormenta e Tremor também em batalha terrestre** (Tormenta: −moral e mais perdas do inimigo, 20% de chance de virar contra você; Tremor: fere tudo num raio de 60 km) — isto amplia o §8 Prodígios; marcha 15→25 km/dia; pausa exata com recuo de poucos dias; Profecia revela intenções decididas ≥ 1 ano antes; Rascunhos ativos na M3; Juramento registrado no Legado; foco por cidade (Crescer/Construir/Recrutar); até 3 Heróis por reino; rios grandes: atravessar fora de vau custa +2 dias; **salvamento automático já na M2a** com "Continuar"; entrega em M2a-1, M2a-2, M2a-3 e M2b, cada uma publicada.

**Decisões de 2026-12-02 (usuário):** o mundo deve ter **muitas guerras e batalhas** (senão fica monótono); quando a dinastia do jogador se extingue, **o mundo continua guerreando normalmente** (guerras reais continuam, só sem o jogador). Cada fase deve ser entregue em no máximo ~1–2 horas, publicada no Pages, com pendências levadas adiante.

**Fora do protótipo:** multiplayer/servidor, batalhas táticas, combate naval profundo, qualquer coisa depois do Ano 0, monetização, contas/nuvem, loja iOS, WebGPU.

---

## 1. Visão

Um **grand strategy em tempo real, 2,5D, no mapa real da Terra** (uma maquete pintada vista de cima, com câmera que inclina ao aproximar), para navegador em tela cheia e PWA instalável. **Desde a M4 (decisão do usuário, 2026-12-02): jogo de PC primeiro**, com profundidade de grand strategy (muitos painéis, tabelas e gráficos de análise); rodar no celular continua funcionando, mas é um extra e não limita a profundidade. Civilizações **não são históricas**: nascem proceduralmente a partir de 4000 a.S. por uniões, revoltas, colonização e fusão de tribos. O jogador é uma **dinastia**. O mundo começa **mágico** (Era do Lume), perde a magia no **Dia 0** (o Silêncio) e, nas eras futuras, vai de máquinas a vapor até o cosmos em busca da magia perdida.

### Pilares
1. **Terra real, nomes inventados.** Geografia de dados públicos; todo nome é procedural.
2. **Sem províncias, sem hexágonos.** Território é um campo contínuo — fronteiras de **tinta viva** que escorrem, preenchem espaço e racham.
3. **Civilizações nascem.** Nove caminhos de nascimento; a história é emergente e registrada numa Crônica com causas.
4. **Movimento estilo mapa de campanha de Total War**, em tempo real com **velocidades estilo Paradox** e **pausa automática** em eventos importantes.
5. **Beleza absoluta.** Cada era tem seu visual; a Era do Lume é uma **Maquete Iluminada**: o mundo como uma maquete pintada à mão, com cores saturadas, miniaturas grandes e legíveis (árvores, cidades, exércitos, monumentos) e o ouro vivo do Lume. A moldura (HUD, título, Crônica) é de manuscrito iluminado.

---

## 2. Controle do tempo

RTS em tempo real com pausa e 5 velocidades. 1 tick de simulação = 1 dia de jogo.

| Vel. | Glifo | Ritmo | 1 ano dura | Uso |
|---|---|---|---|---|
| 0 | Eclipse | pausa | — | decidir, traçar rotas (ordens funcionam pausado) |
| 1 | Lua fina | 1 dia/s | 6 min | batalha, cerco |
| 2 | Crescente | 1 semana/s | 52 s | marcha |
| 3 | Gibosa | 1 mês/s | 12 s | gestão |
| 4 | Cheia | 1 estação/s | 4 s | paz, expansão |
| 5 | Cheia com halo | 1 ano/s | 1 s | séculos calmos |

Campanha completa até o Dia 0: **6–9 h**, em sessões de 20–40 min. Se o Worker não acompanhar, a velocidade cai suavemente (nunca pula passos) e o anel mostra o ritmo real.

Camadas da simulação: exércitos todo dia; campo de influência a cada 5 dias; economia todo mês; demografia, línguas e ideias todo ano.

### O Astrolábio (HUD de tempo, canto inferior direito)
- Botão de pausa de 72 px a `24px + safe-area` das bordas; **anel do calendário** com as 4 estações em aquarela e ponteiro de ouro (na vel. 5 dá uma volta por segundo).
- **Arco das cinco luas**: alvos de 48 px num arco de 90° (raio ~104 px), da esquerda (1) para cima (5). Subir = acelerar. Arrastar do centro até uma lua escolhe a velocidade.
- Toque longo no Astrolábio abre as **Leis do Tempo**. Faixa de 24 px livre ao redor. Opção "mão esquerda" espelha o layout.
- Gestos: **toque com dois dedos** no mapa = pausa/retoma. Teclado: Espaço, 1–5, +/−, Tab (próximo aviso), C (Crônica), M (modo de mapa), F (tela cheia).
- **Pausado**: água, rios, nuvens, árvores e partículas congelam no meio do movimento, a maquete perde ~15% da cor, a vinheta escurece, som abafado, o centro vira um eclipse com coroa dourada pulsando.
- Sair do app, trocar de aba ou virar para retrato **pausa e salva**.
- A pele do Astrolábio muda por era (ampulheta-astrolábio de ouro → alavanca de latão → relógio de sol holográfico → pulsar); a posição nunca muda.

### Leis do Tempo (pausa automática)
Cada categoria: **Pausar**, **Frear** (cai para vel. 2), **Avisar** ou **Silenciar**.

| Categoria | Padrão |
|---|---|
| Decisão da dinastia | Pausar (fixo) |
| Guerra declarada contra você/aliado | Pausar |
| Batalha do seu exército | Pausar + abre cartão; vel. máx. 1 durante a batalha |
| Cerco cai | Pausar |
| Revolta, secessão, guerra de sucessão | Pausar |
| Morte do chefe, herdeiro, proposta de casamento | Pausar |
| Presságio divino / sinais do Silêncio | Pausar |
| Civ nasce a ≤30 dias de viagem da sua fronteira | Frear |
| Exército chegou, suprimento crítico | Frear |
| Frente de ideia chega, terra nova revelada | Avisar |
| Seca na estepe, fatos distantes | Avisar |

Anti-spam: vários eventos no mesmo tick = 1 pausa; mesma categoria+origem não repausa por 90 dias de jogo; 1,5 s de folga após retomar.

### Avisos
Até 3 cartões no canto superior esquerdo + contador. Cada um: símbolo em folha de ouro, título procedural, data, distância em dias de viagem; os que pausaram têm um pequeno eclipse. Tocar = câmera voa até o local (pincelada); deslizar = dispensa; toque longo = silencia o tipo. Tudo fica na Crônica.

### Layout em paisagem
```
+------------------------------------------------------------------------------+
| (O) Casa Vessar   2731 a.S. · Verão · Era do Lume     [Crônica][Árvore][≡]   |
|  Legado 1.240     Riqueza 320 · Grão 1,1k · Lume 14 · Autoridade 62%         |
| [! Guerra: Liga Livre de V.]                                                 |
| [* Nasce: Reino de Toruma ]          M A P A                                 |
|  +4 avisos                                                   (4)  (5)        |
|                                                          (3)                 |
|                                                        (2)    .-------.      |
|                                                       (1)     |ECLIPSE|      |
| [Próx. aviso] [Mapa: Reinos ^]  [Mover|Acampar|OK]            '-------'      |
+------------------------------------------------------------------------------+
  polegar esquerdo: atenção                              polegar direito: tempo
```

---

## 3. O mapa

- **Dados reais (públicos):** Natural Earth (costas, lagos, rios, geleiras — domínio público), NOAA ETOPO (relevo e batimetria — domínio público), clima/biomas (Köppen-Geiger, Beck et al., CC BY 4.0, ou equivalente aberto). Créditos obrigatórios na tela de créditos.
- **Dados em equiretangular** (lon −180..180, lat 90..−90). **Exibição em projeção Patterson** (cilíndrica, feita para mapas-múndi bonitos), recortada em ~80°N–58°S, com **volta leste-oeste**.
- **Grade de simulação** (M1+): 1024×512 (~39 km/célula) com tabela de km por linha; renderização em 4096×2048 (M0) e detalhe procedural no zoom próximo.
- **Três faixas de zoom** que se fundem suavemente. A câmera **inclina com o zoom**: de cima no Atlas, até ~45° no Campo, para as miniaturas "ficarem em pé". **Escala fixa no mundo:** estruturas, monumentos (Nascentes), cidades e construções têm tamanho fixo em km — nunca crescem nem encolhem com o zoom; de longe ficam pequenas, de perto mostram detalhe. Só a **vegetação** muda de escala com o zoom (níveis que se fundem). **Unidades/exércitos** (M2) também têm escala fixa até um zoom específico e só a partir dali ganham um leve aumento para continuar clicáveis — sempre pequenas, nunca gigantes.
  - **Atlas** (40.000–8.000 km de largura; câmera a pino): a maquete inteira pintada, nuvens grandes passando por cima, terminador dia/noite, cores políticas e nomes curvos (M1), cidades como estandartes.
  - **Campanha** (8.000–1.500 km; inclinação 0→30°): relevo em volume, florestas de miniaturas, Nascentes monumentais, cidades e exércitos como miniaturas em escala fixa, fronteiras (M1), rios principais. As nuvens se abrem ao entrar.
  - **Campo** (1.500–50 km; inclinação 30→45°): a maquete completa — árvores individuais, construções, muralhas, plantações, estradas, poeira e pegadas, todos os rios, efeito de miniatura (tilt-shift) mais forte. **Decisão 2026-11-29:** o zoom mínimo desce de 150 para **~50 km** para que uma cidade grande ocupe boa parte da tela; as cidades também ganham mais detalhe e destaque. Rios **nunca** passam por cima de cidades (a cidade abre clareira e o rio contorna/atravessa só por pontes e cais), árvores perto de cidades ficam em escala coerente com as casas, e a cor do reino se recolhe para a borda no zoom próximo (o chão mostra o terreno).

### Fronteiras de "tinta viva" (M1)
- Campo de controle contínuo. Emissores: acampamento 25, aldeia/vila/cidade 45/80/130, capital +30, forte 70 (só militar), horda nômade 40 (móvel), exército em terra inimiga (zona de controle → ocupação).
- Custo de entrada por terreno (base 10): campo 10, floresta 16, colinas 22, pântano 25, deserto 30, montanha 45, geleira 90. Estradas ×0,4; ao longo de rio ×0,6; atravessar rio +15. Mar raso perto da costa 20 só com navegação.
- Expansão depende do terreno: planícies em anos, montanhas em décadas, desertos travam; rios viram faixas de civilização. Fronteiras naturais emergem sozinhas.
- Histerese: um desafiante precisa de P > ctrl × 1,25 por 30 ticks para virar a célula. Contestado (±20%) = metade da renda, desenhado hachurado.
- **Fronteira × núcleo:** núcleo cresce +1/ano com autoridade > 0,5; fronteira (<25) rende 25% e vira fácil; núcleo (≥100) rende tudo e é 2× mais difícil de virar.
- **Autoridade** = dias de viagem até a capital vs. alcance (6/10/18/35 dias para tribo/chefia/reino/império). Transferência política (secessão, união) **reatribui instantaneamente a bacia** da cidade, com animação de rachadura/carimbo, depois o CA assenta.
- **Render:** owner/ctrl como texturas inteiras na GPU; contornos suaves por ponderação bilinear + ruído de baixa frequência; jump-flood para distância até a fronteira; preenchimento aquarela (pigmento acumulado nos 0–8 px da borda); linha de tinta 1,5–2,5 px; "borda molhada" que brilha 5 s na terra recém-ganha; hachura contestada; listras de ocupação; cores OKLCH com linhagem (filhas herdam o tom ±20–40°, vizinhos ΔE_OK ≥ 0,10, checagem de daltonismo).

---

## 4. Civilizações

### Mundo inicial (4000 a.S.)
Mapa de fertilidade (clima × proximidade de rio × costa × (1 − declive)); Poisson-disk ponderado ~250 km → **~40 culturas-berço**, **~150 bandos**. Vales de rios são *prováveis*, não garantidos. Seeds compartilháveis (`mundo#A7F3`). Simulação determinística (RNG xoshiro128 com seed, ponto fixo, tabelas no lugar de `Math.sin/exp`, checksum anual).

**Aglomerado do Velho Mundo (decisão 2026-11-29, pedido do usuário):** a densidade de povos **não é uniforme**. O arco Mediterrâneo–Crescente Fértil–Europa deve formar um **aglomerado denso de civilizações pequenas e vizinhas** — Grécia e Egeu, Itália, Ibéria, Gália, Germânia, Grã-Bretanha e Irlanda, Escandinávia, Bálcãs, Anatólia, Levante, Mesopotâmia/Suméria, Pérsia, Nilo e Norte da África — e um pouco mais denso também na Ásia (Índia/Indo, China/Yangtzé–Amarelo, Sudeste Asiático, Japão/Coreia). Como se faz, sem nomes nem nações reais: (1) **berços garantidos** nos grandes vales (Nilo, Tigre-Eufrates, Indo, Amarelo, Yangtzé); (2) **peso regional de semeadura** (mais bandos iniciais e culturas-berço nessas regiões, espaçamento menor que os ~250 km padrão); (3) **fragmentação geográfica**: penínsulas, ilhas, costas recortadas e montanhas encarecem a expansão e favorecem secessões, então o mapa político ali vira um mosaico de reinos médios em vez de um império gigante; (4) o resto do mundo continua vivo, só menos denso. Meta de leitura no Atlas de 2000 a.S. a 300 a.S.: **dezenas de nomes** só na Europa + Oriente Médio + Norte da África.

### Estágios
Bando → Tribo (aldeia fixa, 2k+ pop, 6 dias) → Chefia (**30 mil pessoas no total**, líder com prestígio ≥40, 10 dias) → Reino (**110 mil pessoas no total**, capital Vila de 5k+, escrita, 18 dias) → Império (1M pop e 2+ culturas ou 3+ reinos súditos, 35 dias). Desde 2026-12-04 (§6g) o estágio segue a população total, não o número de cidades.

### Nove formas de nascer
1. **Êxodo** de um bando superpovoado (150–600 km).
2. **União tribal** (3+ tribos da mesma cultura, líder dominante ou ameaça externa) — carimbo de tinta.
3. **Federação** contra hegemon >2× mais forte (dissolve após 80 anos sem ameaça).
4. **Casamento → união pessoal → reino unido** (50 anos com lealdade média >60).
5. **Colônia → independência** ("Nova X", "Liga Livre de Y") quando a identidade colonial >70 e a lealdade cai.
6. **Guerra civil de sucessão** (leis: primogenitura, eletiva, tanistria, senioridade).
7. **Colapso** em 3–8 sucessoras (legitimidade <20 e tamanho >1,5× capacidade).
8. **Conquista da estepe** que é assimilada após ~4 gerações.
9. **Senhor da guerra**: general sem pagamento e sem contato com a capital se declara rei.

Mais os nascimentos mágicos: **Revolta do Profeta**, **União por Mandato**, **Cisma**, **Crepúsculo de um Nume**, **Êxodo dos Hereges**.

### Povos que chegam (decisão 2026-11-29, pedido do usuário)
O mundo nunca fica parado: durante toda a Era do Lume **novos bandos surgem** (povos errantes vindos de terras ainda vazias, de montanhas, estepes e florestas) e procuram onde se assentar. **No Ano 0 (o Silêncio) param de surgir.**
- **Onde surgem:** ao redor das civilizações existentes, nas terras livres a algumas centenas de km da fronteira, com mais frequência onde a terra vizinha é fértil e ainda livre, e onde há fronteira longa com o vazio. Também surgem, mais raros, em regiões vazias e férteis longe de todos. A taxa é por **frente de fronteira livre**, então uma civilização **isolada** recebe vizinhos com o tempo; a soma mundial tem teto para não lotar o mapa.
- **Cada bando tem sua própria cultura** (nova, derivada de uma vizinha ou sorteada da região) e língua; nome e bandeira próprios.
- **Assentar dentro de uma civilização — sempre na borda:** o bando só pode se fixar em células **da faixa de fronteira** (nunca no miolo, nunca em salpicos aleatórios), coladas à borda externa e contíguas. Assim a civ ganha população e uma **nova minoria cultural** naquela borda; essa minoria traz **pressão de separação** (lealdade menor, revoltas, secessão) que a civ precisa administrar (M2: integrar, conceder autonomia, reprimir). Se um dia se separar, sai **um pedaço contíguo da borda — sem fronteiras retalhadas (border gore)**.
- **Assentar fora — nasce uma civ nova:** se houver terra livre boa, o bando se fixa ali e vira um novo Bando/Tribo independente, vizinho da civ.
- **Escolha** (determinística, por seed): força relativa, fertilidade, hospitalidade cultural e espaço livre decidem entre entrar na civ ou fundar uma nova.
- **Leitura no mapa e na Crônica:** a chegada aparece como um acampamento em movimento com trilha pontilhada; a Crônica registra "Chegam os X às margens de Y" / "Os X se assentam na fronteira de Y" / "Os X fundam um povo novo". A minoria aparece no modo **Culturas** como uma mancha de cor na borda.
- Não muda a regra dos nascimentos acima: êxodos, colapsos e secessões continuam; isto **soma** vida ao mundo.

### Lealdade (fonte única de verdade das revoltas)
Por assentamento, por mês: `+0,04·legitimidade − 1,5·max(0, dias/alcance − 1) − 0,8·distânciaCultural − 0,5·sobreextensão − cansaço de guerra − impostos + 0,3·guarnição + 1·ligado por estrada`. Abaixo de 25 por 5 anos → agrupamento por flood-fill → secessão com probabilidade `(popGrupo/popPolity) × (1 − coesão/100)`. Mínimo de 30 anos de vida por polity; **prenúncio** visível (brilho de inquietação, ícone "fermentando") 5–20 anos antes.

### Coroa × Cultura
Fronteira política anda rápido, cultura devagar (~1 célula/5 anos). Onde não batem, a terra é instável — é ali que nascem civs. Modo de mapa mostra onde revoltas fermentam.

### Identidade procedural
- **Línguas:** fonologia por cultura (8–22 consoantes, 3–7 vogais, sílabas CV/CVC/CCVN…), ~60 morfemas. Na cisão cultural aplicam-se 2–4 mudanças sonoras (p→f, k→h/_V, queda de vogal final, a→o): "Kerasu" → "Hersu", "Kras".
- **Nomes de civs:** raiz inventada + **descritor em português**: "Liga Livre de Vessa", "Reino Unido de Tavar-Ithra", "Nova Karum", "Segundo Império de Oru". Filtro de palavrões/ofensas (pt/en/es).
- **Bandeiras hereditárias:** divisão heráldica + 2–3 tinturas + carga (~40 glifos vetoriais). Rebelde inverte tinturas; união esquarteja; colônia leva a mãe no cantão. Estandartes totêmicos antes de ~1500 a.S. **Filtro contra símbolos de ódio** (cruzes de braços dobrados, runas duplas em raio etc.).
- **Crônica:** eventos `{ano, tipo, atores, lugar, causas[]}` renderizados por modelos ("Em 2311 a.S., as cidades costeiras de Vessa, cansadas do tributo de Karum, ergueram-se sob Ithra Venn e proclamaram a Liga Livre de Vessa."). Eras nomeadas automaticamente. **Árvore das Nações** e **Árvore dos Deuses**. **Timelapse** (raster 512×256 a cada 10–25 anos, RLE).

---

## 5. O jogador: a Dinastia

Você começa como os anciãos de um bando de ~800 pessoas num vale que escolhe. A cerimônia **"Nasce um povo"** (nome, estandarte, língua) é o primeiro grande momento — e é a **união dos clãs**: o bando sai dela já como tribo (decisão de 2026-12-01). Quando o reino se parte, você **segue o herdeiro** para um dos pedaços (pode liderar a revolta contra o próprio império). Sem herdeiros no trono: exílio numa corte estrangeira, casar de volta ou revoltar. Fim só quando a linhagem se extingue. A "Mãe das Nações" pode virar **deusa** das nações-filhas.

---

## 6. Economia, Ideias e objetivos

- **Recursos:** Comida (local), Riqueza, Mão de obra, Autoridade (capital político) e **Lume** (magia).
- **Recursos estratégicos** seguem a geologia: cobre e ferro em cordilheiras, **estanho raríssimo** (6–10 jazidas), cavalos na estepe, madeira, sal, incenso.
- **Assentamentos:** Acampamento 200 → Aldeia 1k → Vila 5k → Cidade 20k → Grande Cidade 80k; crescimento logístico limitado pela comida da área (raio ≈ 30 km × √nível). Um **foco** por cidade (Crescer/Construir/Recrutar) e uma **Grande Obra** por nível (Celeiro, Muralhas, Templo, Porto, Biblioteca). Sem fila de construção.
- **Ideias em vez de árvore** (substituído pela árvore de pesquisa da M5, §6c): ~24 (Cobre, Irrigação, Escrita, Bronze, Carro de guerra, Vela, Ferro, Moeda, Alfabeto, Falange, Estradas, Arco montado, Filosofia…) inventadas onde há condições e **espalhadas pelo mapa como frentes brilhantes**. Fechar fronteiras protege a tradição e atrasa.
- **Rotas do Estanho:** caravanas e navios visíveis; cortá-las enfraquece exércitos de bronze e alimenta o **Grande Colapso** (~1200 a.S.).
- **Pulso da Estepe:** ciclos de seca lançam hordas nômades.
- **Saara Verde:** bioma alternativo que seca entre ~3500 e 2500 a.S., ligado ao Lume.
- **Legado:** povos governados/ano, Ideias inventadas primeiro (+300), cidades fundadas (+50, ×3 se existirem no fim), civs-filhas (+200 + 5% do legado delas), Ambições. **Ambições:** escolha 1 de 3 cartas por era ("Controle as duas margens do grande rio").

## 6b. O Mercado (M4) — economia viva (decisões do usuário, 2026-12-02)

Mecânicas de grand strategy econômico com nomes e forma próprios do TopKings (nada de termos de outras franquias).

- **30 bens**, em grupos: Sustento (grão, peixe, gado/carne, frutas, sal), Materiais (madeira, pedra, argila, lã, linho), Metais (cobre, estanho, ferro, ouro, prata), Estratégicos (cavalos, carvão/piche), Oficina (bronze, ferramentas, armas, móveis, tecidos, cerâmica, pão, vinho/cerveja, papel), Luxo (incenso, seda, tinturas, joias, especiarias). A lista exata fica na spec (`docs/M4-SPEC.md`).
- **Todo bem tem destino obrigatório:** exército (grão, armas, cavalos, ferro), produção e obras (ferramentas, pedra, madeira, insumos), população (cestas de sobrevivência, conforto e luxo) e templos (incenso → Fé). Sem demanda o preço cai e a oficina fecha.
- **Jazidas** geradas da Terra real (bioma, relevo, rios, costa, latitude) com a seed; algumas só aparecem com Ideias; minas se esgotam; Saara Verde muda o Norte da África. Miniaturas de tamanho fixo em km; modo de mapa **Recursos**.
- **Lotes e construções** por cidade (o número cresce com o estágio; substitui "uma Grande Obra por nível, sem fila"): Extração (ligada a uma jazida no raio da cidade), Oficinas (transformam bens), Instituições (Escola/Academia → Instrução, Templo, Armazém, Mercado, Porto, Estrada). Construir consome pedra, madeira, ferramentas e Mão de obra; cada cidade tem capacidade de obras por mês, maior com ferramentas.
- **Métodos de produção** por construção (2–3 cada), **desbloqueados pelas Ideias** (M3): ex. Ferraria em bronze → ferro; métodos melhores aumentam o output ou mudam insumos.
- **Eficiência** = base × trabalhadores × ferramentas (insumo consumido, até ~+50%) × instrução (exigência mínima para oficinas avançadas) × Ideias.
- **3 camadas** (camponês, artesão, letrado; leis, partidos e sociedade ficam para fases futuras). Cada uma tem cestas de sobrevivência/conforto/luxo com substituição; o **padrão de vida** (0–10) afeta crescimento, lealdade/revolta, instrução e **migração** entre cidades.
- **Dinheiro circulando:** construções vendem ao preço da Feira, pagam salários; as camadas compram suas cestas; o governo tributa.
- **Feiras** (regiões de mercado por conectividade de rios, estradas e costa) com **preço por oferta e demanda**.
- **Comércio orgânico:** mercadores e caravanas movem bens pela diferença de preço, com capacidade limitada por estradas/portos; guerra bloqueia rotas; Rascunhos atacam caravanas.
- **Tratados comerciais:** contratos grandes e específicos entre reinos (bem, quantidade/mês, preço, duração); o jogador propõe ou a IA manda a carta. Carta da IA ao jogador espera 180 dias (entre IAs, 60); o cartão da carta fecha no clique mesmo se ela já tiver expirado (2026-12-03).
- **Impostos:** por cabeça (por camada), sobre comércio (pedágio/tarifa) e sobre produção; **alíquota por bem de −500% a +500%** (negativo = incentivo pago pelo governo).
- **Investimento orgânico:** artesãos e letrados com poupança constroem oficinas lucrativas sozinhos; o jogador também constrói.
- **Estoque:** celeiro por cidade, total do reino e **Tesouro Real**; comida estraga sem celeiro.
- **Saídas do Tesouro** (para o dinheiro não se acumular sem fim; decidido na otimização da M4, 2026-12-02): manutenção das construções, soldo do exército, gastos da corte (nada abaixo de 3 meses de renda no Tesouro; ~10% da renda; com mais de 36 meses de renda guardados gasta também 3%/mês do excedente; teto de 15% da renda até 36 meses, subindo suave até 40% aos 72 meses) e investimento da IA em lotes. A alíquota positiva por bem funciona como imposto sobre a venda; a negativa, como incentivo pago ao produtor (cortado se o Tesouro estiver no vermelho).
- **Exército** consome bens; sem equipamento perde qualidade.
- **Crônica econômica:** fomes, picos de preço, rotas fechadas, primeira chegada de um bem.
- **Interfaces:** **Livro de Contas do Reino** (Estoque, Produção com cadeia, Mercado com preços e oferta×demanda, Impostos e incentivos, População e instrução, Orçamento, Tratados), gráficos de histórico de tudo, cartão de cidade com lotes, modos de mapa Recursos, Feiras, Prosperidade e Instrução.
- **Nível de detalhe:** reinos distantes do jogador têm a economia somada no nível do reino.

---

## 6c. Hostes, Mar e Diplomacia (M5) — decisões do usuário, 2026-12-02

Inspirado em grand strategy (EU4, Victoria 3, Civ6), com nomes e forma próprios do TopKings. Entrega em duas passadas de ~2 h: **Passada A** (tudo abaixo menos o que está marcado B) e **Passada B** (marinha, estoque de frota, IA logística, criação de civilização).

**Pesquisa (substitui "Ideias em vez de árvore")**
- As Ideias viram uma **árvore de pesquisa**: cada reino pesquisa a Ideia que quiser, desde que tenha os pré-requisitos; não precisa estar perto de onde ela nasceu.
- Pontos de pesquisa vêm dos **Letrados** e da **Instrução** (e do orçamento de educação).
- A difusão por frentes continua, como em EU4, mas só dá **bônus alto de pesquisa** (até ~+75%) naquela Ideia para quem a vê chegar pelos vizinhos.
- Ideias liberam métodos de produção (M4), **tipos de unidade terrestre e naval**. Navios de alto mar (caravela) ficam fora do escopo (~1400).

**Unidades e exércitos (substitui "Erguer hoste")**
- Cada cidade **constrói unidades** (custam bens, Riqueza, mão de obra e tempo; mantêm-se com soldo e bens por mês). Tipos iniciais: Lanceiros, Arqueiros, Cavaleiros (com cavalos), depois os liberados por Ideias; **Colono** e **Explorador**.
- Um exército é um grupo de unidades; existe até morrer ou ser dissolvido. Separar, juntar, dissolver unidade por unidade.
- Cada unidade tem **homens sãos, feridos e mortos**: feridos voltam com tempo, mortos não.
- **Painel de unidades** no canto superior direito: todas as unidades/exércitos de terra e mar, rolagem vertical, arrastar para criar **grupos** com ícone e cor; clicar seleciona e voa até eles.

**Suprimento e desgaste**
- Cada cidade **sustenta** um número de unidades militares proporcional à população; acima disso há desgaste. Longe de cidades também há desgaste. Reabastece em cidades próprias, de **aliados** e de quem tem **fronteiras abertas**.
- **Barra de desgaste** em toda unidade (terra e mar): **vermelho** perde homens; **amarelo** estável; **verde** recupera feridos. A cor final é a **pior** entre a do orçamento e a do suprimento.
- **Ícone do motivo** sobre a unidade de terra em desgaste, com tooltip (ex.: "a cidade não sustenta 4 unidades, limite 2"; "longe de cidades"; "território fechado"; "orçamento cortado").
- Exploradores também se desgastam: um limite natural de até onde chegam a pé.

**Orçamento por setor (Paradox)**
- Controles no Orçamento para **exército, marinha, construção, educação e corte** (setores do Estado; economia privada fica para a fase de sociedade, leis, partidos e governos).
- Exército/marinha: corte → vermelho (perdas lentas, não catastróficas), pequeno → amarelo, bom → verde. Construção: ritmo das obras. Educação: Instrução e pesquisa.

**Colonização (Civ6)**
- O **Colono** é construído numa cidade (tira população dela) e come muita comida por mês até colonizar (o custo aparece antes de construir). Anda sozinho ou dentro de um exército e tem a ação **Colonizar**, que funda uma aldeia. Ícone de **terra** ou **mar** acima dele diz se o lugar terá acesso ao mar. A IA usa o mesmo sistema.

**Exploração e névoa**
- Unidades revelam o mar de nuvens em volta. O **Explorador** é rápido e enxerga longe.
- Tratado com um reino ou guerra contra ele revela todo o seu território; existe o tratado de **compartilhar mapas**, que junta os mapas conhecidos dos dois (na assinatura e uma vez por ano; regra em §6h.1 "Mapa conhecido da IA").
- A IA também tem mapa: cada povo conhece só o que suas cidades, unidades e exploradores viram, e coloniza só terra que conhece (§6h.1).
- Reinos não descobertos não aparecem em listas (tratados, ranking mostra "?" e "Desconhecida" no lugar da bandeira).

**Fronteiras**
- Não se entra em território alheio sem **fronteiras abertas** (vale para os dois lados) ou guerra. A fronteira também cobre uma **zona marítima** invisível que bloqueia navios (B). Ao apontar um destino bloqueado, o cursor explica o motivo.

**Diplomacia**
- **Relações** (−100 a +100) entre cada par de reinos: sobem com presentes, tratados, casamentos e "melhorar relações"; caem com guerras, fronteiras, recusas e rivalidade. A IA tem interesses e muda relações sozinha.
- **Relutância** trava tratados: comércio, mapas, fronteiras abertas, portos compartilhados (B) e **aliança**.
- **Aliança:** o aliado é chamado para guerras **defensivas e ofensivas** e precisa aceitar; recusar custa relação. Placas de cidade e insígnias de exércitos e frotas: verde nas próprias, azul nas aliadas, vermelho em guerra.
- **Cartão diplomático** ao clicar num reino: tratados, melhorar relações, aliança, declarar guerra, etc.

**Ranking de potências (Victoria 3)**
- Pontuação geral soma exército, marinha, tecnologia, qualidade de vida, tamanho, população e economia. **Top 10 ouro** (grandes potências), **11–32 prata**, **33+ bronze**. O cartão do reino mostra bandeira e posição.

**Interface**
- Uma **janela única de cidade** com todas as informações e ações.
- Lume, Ideias (árvore) e Livro de Contas descem para uma barra **abaixo do cartão do reino**; avisos viram **ícones (medalhões) à direita** dele, como num grand strategy: passar o mouse desdobra o cartão do aviso; clicar abre um **modal de decisão** no centro.
- **Eventos de decisão** (estilo Paradox) pausam o jogo.
- **Placas de cidade** com nome, bandeira e população (fundo verde nas cidades próprias, vermelho em guerra, azul aliado); bandeira ao lado das unidades.
- **Tooltips em tudo**: depois de 3 s o tooltip trava e aceita o mouse; termos sublinhados abrem outro tooltip; até 3 abertos. Nome do recurso ao passar o mouse nos depósitos.
- **Enciclopédia** com busca e aba de **Tutorial**. **Regra de ouro:** toda atualização do jogo atualiza a Enciclopédia e o Tutorial.

**Identidade**
- **Gerador de bandeiras** com 500+ cargas e símbolos, divisões, bordas e brasões; filtro contra símbolos reais.
- **Nomes** melhores: nada de "Nova X" genérico para colônias; títulos de Estado variados (Império, República, Principado, Liga, Confederação…) e raízes próprias.
- **Cada mundo novo tem uma seed nova** (32 bits).
- **Criar civilização** no início (B): bandeira, cor, nome, cultura, lugar escolhido ou sorteado.

**Marinha (Passada B)**
- **Navios aprovados (2026-12-02):** Barco a Remo (Ideia Barco a Remo; cidade costeira ou de rio com saída para o mar; explora a costa, transporte baixo), Barca de Carga (Barco a Remo; porto; transporte e estoque altos), Galé (Galé; porto com Estaleiro; guerra costeira, transporte médio), Galé Grande (Galé + Ferro; porto com Estaleiro; guerra pesada, mais casco), Nau Mercante à Vela (Vela; porto com Estaleiro; transporte longo, desgasta menos no alto mar). Caravela e navios de alto mar: fora do escopo.
- **Mar só de navio (2026-12-02):** o embarque automático da M2 (hoste que entrava sozinha no mar costeiro) acabou. Rota de terra nunca passa pela água; atravessar mar exige frota com transporte e o botão Embarcar.
- **Rotas e fronteiras fechadas (2026-12-02):** a rota de uma hoste do jogador contorna os reinos cuja fronteira está fechada para ela; se não houver volta por fora, a ordem é recusada e o cursor avisa **fronteira fechada no caminho**. A prévia nunca desenha um caminho por dentro de território fechado.
- **Descoberta ao nascer (2026-12-02):** um povo novo já conhece os reinos e bandos que enxerga em volta de casa (~220 km). Bandos errantes, sem território, são descobertos pela vista das unidades do jogador e pela varredura de contato perto das terras de qualquer reino.
- **Tribos e bandos são povos de verdade (2026-12-02, pedido do usuário):** dá para interagir com tribos e bandos de todas as formas, nos dois sentidos (reino↔tribo, tribo↔tribo, reino↔bando): melhorar relações, todos os pactos (não agressão, fronteiras abertas, mapas, aliança), tratados comerciais e guerra. Isso revoga "bandos não guerreiam" (M2 Decisão 4) **para o jogador**: ele pode declarar guerra a um bando e ser atacado por um. Um bando não tem terra para ceder: a paz com ele é branca ou um tributo, e seu acampamento móvel não é anexado. A IA só ataca bandos que encostam nela (sem caçadas pelo mundo). **Guerreiros da Tribo:** unidade militar barata que se recruta já num Acampamento ou numa Aldeia (antes de Lanceiros, que pedem Vila); poucos homens, sem ideia exigida. Todo bloqueio que sobrar aparece com o motivo escrito antes do clique.
- **Jazida só no território (2026-12-02):** além dos 60 km, a jazida precisa estar dentro do território do reino da cidade. Em terra de ninguém ou de outro povo não vale; se a fronteira recuar, a obra para de render. O cartão da cidade diz de quem é a terra.
- **Hostes da IA sem leva (2026-12-02):** tribos e bandos (IA e jogador) não usam mais a velha ordem "erguer hoste": recrutam Guerreiros da Tribo pela mesma regra do jogador.
- **Cartões pausam o tempo (2026-12-02):** abrir qualquer cartão, janela ou modal (cidade, diplomacia, livro, cartas de guerra, paz e tratado, decisões) pausa o tempo, e o jogador não despausa enquanto algo estiver aberto (o espaço avisa). Ao fechar o último, o tempo volta se foi o cartão que pausou. O espaço nunca aperta o botão em foco.
- **Receita prevista (2026-12-02):** mudar imposto ou orçamento recalcula na hora (mesmo pausado) a receita, a despesa e o saldo do mês: o último mês com as alíquotas novas, marcado "prevista", até o mês seguinte fechar.
- **Barra do topo (2026-12-02):** Tesouro com saldo do mês, comida real dos celeiros com balanço, povo, mão de obra atual/máxima, hostes, Autoridade e Lume, cada um com dica.
- **Mundo que não nasce (2026-12-02):** sem economia real o jogo não inventa mais feiras, rotas e cartas (o feed falso só com `?econfake`). Se a simulação cai ou não responde em 45 s, um aviso "O mundo não carregou" oferece **Tentar de novo** (o save fica guardado). A tela **Escolha seu povo** pausa o tempo. O anel de alcance das jazidas fica no mapa até o botão **✕ Fechar** da HUD (ou Esc).
- **Clique direito dispensa aviso (2026-12-02):** clicar com o botão direito num balão de aviso o dispensa na hora (com som e animação); um balão agrupado (×N) leva todas as notícias juntas. Decisões obrigatórias não são avisos e não somem assim.
- **Hostes pequenas não somem ao nascer (2026-12-03):** uma hoste se desfaz abaixo de 100 homens ou de metade da sua força cheia, o que for menor; antes, os Guerreiros da Tribo (80 homens) eram apagados no mesmo dia em que ficavam prontos. A fila da cidade mostra os dias que faltam.
- **Pontos de pesquisa guardados (2026-12-03):** sem Ideia escolhida, os pontos do jogador acumulam sem teto e entram na próxima Ideia escolhida (o painel Pesquisa mostra o saldo); a IA continua com teto de 24 meses.
- **Hostes não andam sobre a água (2026-12-03):** a rota a pé nunca corta lagos nem estreitos: sem atalho em diagonal entre duas células de água que se tocam só pela quina (o Baikal era cruzado assim), linha reta conferida célula a célula (também o primeiro e o último trecho, da posição exata da hoste e até o ponto clicado) e rotas longas nunca encurtadas por cima da água; destino do outro lado da água é recusado ("Sem caminho por terra: ... embarque numa frota"). Lagos menores que uma célula (~39 km, ex.: Genebra) e estreitos mais finos que ela (Dardanelos) ficam abaixo da resolução do mundo.
- **Painel de diplomacia (2026-12-03):** no canto superior direito, sob o painel de unidades e no mesmo estilo (recolhível), lista tudo o que está em andamento com outros povos: Guerras (placar do nosso lado, paz à espera), Pactos (sem prazo), Tratados comerciais (bem, sentido, qtd/mês, meses cumpridos, à espera de resposta) e Relações (enviado, cartas, relações subindo ▲ ou caindo ▼); clicar numa linha abre o cartão diplomático do reino.
- **Terra ao redor em % e prévia do colono (2026-12-03):** os chips de Terra ao redor mostram o % de cada potencial (0% riscado com "—" = a obra é recusada), com tooltip das obras, nível máximo e rendimento; antes de fundar, Colonizar (e o painel da unidade) mostra a terra que a nova Aldeia teria onde o colono está, se terá mar e as jazidas conhecidas a até 60 km (cálculo só de visualização no worker, sem afetar a simulação).
- **Madeira, pedra e ferramentas sem beco sem saída (2026-12-03):** o 1º nível de toda Extração sem Ideia custa só 40 de obra + 10 de Riqueza, e o da Ferraria/Olaria 60 de obra + 15 de Riqueza (Ferraria já na Aldeia); do nível 2 em diante vale o custo normal com ferramentas. Cidade nova começa com 20 de madeira, 10 de pedra e 3 de ferramentas. Os potenciais seguem a Terra real: Rocha conta deserto rochoso, escarpas e pedras de campo (o Nilo tem pedra), Mata conta bosques úmidos e mata ciliar dos grandes rios (pouca no Nilo); Mata/Rocha/Barro rendem 0,5 + potencial. Os bens da obra saem do celeiro da própria cidade (não há estoque nacional). Toda cidade lasca em casa algumas ferramentas de pedra sem lote (0,25 por mil pessoas por mês, 2 pedra + 1 madeira, ou 1 gado como cabo de osso onde falta madeira) até uma reserva de 12: nenhuma cidade de lotes cheios fica sem ferramentas, mas oficinas e instituições pedem Ferraria ou comércio. A Ferraria (Pedra e osso) também aceita osso (gado) no lugar da madeira. A IA ergue Lenhadores, Pedreira, Ferraria e Barreiro primeiro e não repete a Ferraria em outro lote.
- **Barco a Remo só na costa (2026-12-02):** o Barco a Remo navega pela costa e sobe rios, mas não entra em mar aberto. Uma frota com algum Barco a Remo fica presa à costa: uma ordem que exija mar aberto é recusada e aparece um aviso explicando o motivo, igual ao da zona marítima fechada de outro reino. Ao ser lançado, um navio só se junta a frotas da mesma classe (Barco a Remo com Barco a Remo; os outros entre si). No cartão da frota, cada navio pode ser separado numa frota nova, e frotas próprias próximas podem ser juntadas.
- Cidade portuária constrói navios; alguns exigem **Estaleiro**; barcos pequenos em cidades de rio com saída para o mar. Manutenção em bens (madeira), não soldo, sempre paga pelo dono.
- Desgaste lento na costa, rápido em alto mar. Reparo só com a barra verde, perto de cidade própria, aliada ou com **portos compartilhados**. No vermelho a frota perde navios de vez.
- Capacidade de transporte soma na frota; **Embarcar** mostra quantos sobem e quantos ficam. Colonos e exploradores embarcam.
- **Estoque da frota**: carregar/descarregar bens; tropas por perto se abastecem dele; ícone discreto de nível de suprimento (vermelho crítico). A IA entende esse sistema.

## 6d. Teia de Comércio (M5) — decisões do usuário, 2026-12-03

- **Teia de feiras:** todas as feiras do mundo (de todos os povos com feira; bandos não têm feira e seguem trocando do acampamento) se ligam sozinhas às vizinhas por terra/rio e por mar (alcances e Ideias de hoje). As ligações formam uma rede que muda com feiras novas, portos, Ideias e guerras.
- **Mercadores andam pela teia:** o comércio espontâneo entre feiras deixa de ser só entre vizinhas: a mercadoria vai pelo caminho mais barato da teia e passa pelas feiras do meio. Cada feira de passagem cobra **pedágio** (moderado) para o seu dono e ganha volume negociado (mais imposto sobre bens). Cada trecho tem capacidade: congestiona e força caminhos alternativos. Guerra ou cerco fecha o trecho e o comércio desvia. Feiras bem posicionadas (estreitos, istmos, encontros de rios) viram centros regionais ou mundiais naturalmente.
- **Centralidade:** o cartão da feira mostra quanto passa por ela, quanto o pedágio rende e as suas ligações.
- **Variedade atrai mercadores:** quanto mais bens diferentes uma feira tem em estoque (acima de um mínimo de cada), maior a capacidade dos seus mercadores e o volume negociado. Concentrar recursos numa feira cria um centro comercial.
- **Rotas da Coroa:** o jogador (e a IA) cria rotas internas entre as próprias feiras: bem, quantidade por mês, origem e destino; seguem a teia; respeitam a sobra da origem; frete pago pelo tesouro, barato perto e crescendo bem mais rápido que a distância longe. Aba Rotas no Livro de Contas.
- **Tratados entre feiras:** todo tratado comercial diz de qual feira sai e para qual feira vai (exportar e importar). A proposta já sugere a feira sua que mais precisa (ou mais sobra) e a deles que mais sobra (ou mais precisa); dá para trocar. Tratados antigos caem na feira da capital. Tabela com coluna De → Para.
- **Estoque nacional nas obras:** a obra usa o celeiro da cidade e depois as cidades da mesma feira. Uma caixa **Usar estoque nacional** (desmarcada por padrão) no menu Construir deixa buscar o que falta em cidades próprias de outras feiras, com **frete enorme** que cresce com a distância, mostrado antes de confirmar.
- **Um só frete:** obras pelo estoque nacional, Rotas da Coroa e tratados usam a mesma fórmula de frete pela distância na teia.
- **Mapa da Teia:** a teia aparece num **modo de mapa próprio** (botão Mapa), não no mapa normal: ligações mais grossas onde passa mais mercadoria, feiras-centro destacadas, Rotas da Coroa com cor própria.
- **Detalhes (2026-12-03):** cada reino grande tem a feira da capital e ganha outra feira (sede) numa cidade a mais de **250 km** das outras sedes do reino (Aldeia ou maior), ou com **Mercado** pronto a mais de **100 km**; no máximo **6** por reino, e cada cidade entra na sede mais próxima. **Todo povo com Vila tem feira (2026-12-03, substitui o agrupamento regional):** cada povo que não é bando e cuja capital já é **Vila** ou maior tem a **sua própria feira na capital**, perto ou longe do jogador; um povo com capital ainda em Aldeia ou Acampamento compra e vende na feira mais próxima a até 850 km (sem nenhuma, fica fora da teia); bandos nunca têm nem entram em feira. Um povo novo, ou cuja capital acabou de virar Vila, ganha a feira em até meio ano (não espera o fim do ano). Saves antigos refazem a teia sozinhos. (Aldeia como limiar daria ~30% mais feiras e ~30% mais custo de simulação.) Uma sede que já existe só cai abaixo de **70%** dessas distâncias (175 km / 70 km), para as feiras não trocarem de cidade a cada ano. Ligações: terra até 900 km, rio até 1200 km, mar até 2500 km (Vela acima de 600 km), 6 por feira. **Frete** por unidade = 0,04 × (km ÷ 100) × (1 + km ÷ 600), km pela teia (rio × 0,7, mar × 0,6); obra com estoque nacional paga **4×** (mínimo 5 moedas por bem). No tratado o frete é pago por **quem recebe** (bando que recebe: paga quem vende); sem caminho, linha reta × 1,5. A obra pega da **mesma feira de graça** (só obras da Coroa; as orgânicas usam o celeiro próprio); isto substitui o "não há estoque nacional" do §6c. **Pedágio**: 3% do valor por feira estrangeira de passagem + metade do imposto sobre bens daquele reino. **Variedade**: cada bem além de 6 com estoque ≥ max(3, meio mês de uso) soma 7% aos mercadores, até ×2,2. **Centros**: os 3 maiores em passagem (≥ 30/mês) são mundiais; os seguintes até 12% das feiras (≥ 8/mês), regionais. Rotas da Coroa: até 12, a origem guarda 1 mês de uso.

---

## 6e. Clareza de guerra e início — decisões do usuário, 2026-12-04

- **Reinos do início:** além do jogador, só os berços **Grécia, Egito, Mesopotâmia e Pérsia** começam como **Reino** (o bando mais próximo de cada berço, a até 700 km, se assenta com a capital de 6 mil+ pessoas e 3 aldeias, terra em volta, escrita e legitimidade 55); o resto do mundo são bandos. O povo do jogador também nasce **Reino** (capital + 3 aldeias) na cerimônia "Nasce um povo". Esses reinos de origem só voltam a Chefia com menos de 2 assentamentos.
- **Bordas fixas:** terra de povo assentado (tribo ou acima) não decai para ninguém; um vizinho só vira células dele **em guerra**; em paz, crescer só sobre terra livre. Bandos continuam com bordas errantes.
- **Conquista que fica:** na paz com **Ceder o ocupado**, além das cidades ocupadas, as **células ocupadas** pelas hostes do vencedor passam a ele. Paz branca devolve tudo.
- **Cerco visível:** a placa da cidade cercada mostra uma barra vermelha com o progresso até a queda (tooltip: muralha, guarnição, comida).
- **Cartões de batalha e cerco só no clique:** nunca abrem sozinhos; o aviso traz **Ver a batalha** / **Ver o cerco**, e clicar na hoste em combate abre o cartão.
- **Pausa só para surpresas** (substitui "todo cartão pausa", 2026-12-02): só janelas que abrem sozinhas por um acontecimento (carta de tratado, decisão, cartões do Lume, Silêncio, Escolha seu povo) pausam; janelas abertas pelo jogador nunca pausam.
- **Colonos esperam:** mover colonos do jogador só os leva ao destino; a aldeia nasce apenas com **Colonizar**. A IA continua assentando na chegada.
- **Frota em dois toques:** como em terra, o 1º toque marca o destino (linha dourada tracejada), o 2º toque no mesmo ponto confirma; Esc desfaz.
- **Seletor de toque:** um clique sobre várias coisas clicáveis (hostes, frotas, colonos, cidade) abre a lista **Neste ponto** para escolher.
- **Exploradores sozinhos:** botão **Explorar** na unidade de exploradores; eles escolhem o próximo destino (preferem povos desconhecidos, depois terra livre, longe de casa) e voltam para casa abaixo de 60% dos homens (checado no caminho, não só ao chegar). A IA (tribo ou acima) explora atrás de povos que ainda não conhece (regra em §6h.1); ao voltar, o explorador se dissolve na cidade.

## 6f. Território das cidades e Revolta — decisões do usuário, 2026-12-04

**Território por cidade (substitui a borda "viva" de povos assentados e a área de 60 km das jazidas):**
- Toda cidade de um povo assentado (tribo ou acima) tem o **seu território**: um conjunto de células do reino. A borda do reino é a **soma dos territórios** das suas cidades; não existe terra do reino sem cidade. Bandos continuam com bordas errantes.
- O território **cresce sobre terra livre conforme a população** da cidade (raio que sobe com a raiz da população). Uma cidade recém-fundada (~1 mil pessoas ou menos) tem **muito pouco** território (a própria célula e quase nada em volta); uma Vila de 5 mil tem algumas dezenas de km; uma grande cidade, centenas. Em paz o território **nunca toma terra de outra cidade**, só terra livre. Células do reino entre duas cidades próprias ficam com a mais próxima.
- **Área de segurança de 100 km:** cada cidade tem um raio de 100 km. Toda **jazida** (nó de recurso) dentro desse raio **e em território do próprio reino** é sempre dessa cidade; jazida em terra de outro reino nunca é usada. A cidade usa as jazidas do seu território mais as da sua área de segurança (dentro do reino).
- **Distância mínima de 100 km:** nenhuma cidade nova (jogador **e IA**, de qualquer reino) pode nascer a menos de 100 km de outra cidade. Acampamentos de bandos nômades ficam fora da regra. Cidades que já existem a menos disso continuam onde estão. As aldeias dos reinos do início também respeitam os 100 km.
- **Fundar dentro do território de outra cidade (do próprio reino):** o território é **dividido** — as células mais próximas da cidade nova passam para ela, **menos** as que estão a até 100 km de uma cidade existente (a área de segurança protege a terra e as jazidas dela). Fundar em terra de outro reino continua recusado.
- **Não fundar em cima de jazida:** a cidade nasce no ponto exato onde o colono está (não pula para o centro da célula nem para a jazida); fundar a menos de ~10 km de uma jazida é recusado com o motivo ("em cima de uma jazida"). A IA também evita.
- **Botão "Ver área"** (cartão da cidade): mostra o **território da cidade** (contorno) e o **círculo de 100 km** da área de segurança, destacando as jazidas que são dela.
- **Colono selecionado:** mostra um círculo de 100 km em volta do colono (prévia da área de segurança da cidade que ele fundaria), **círculos vermelhos de 100 km** em volta de todas as cidades (de qualquer reino) onde não se pode fundar, e a **prévia dos territórios** depois da fundação, avisando qual cidade perde terra e se alguma perde jazida.

**Conquista:** na guerra só se conquistam **cidades**; terra sem cidade não é tomada sozinha (hostes não viram células). Quando uma cidade cai no cerco, ela é **ocupada na hora com todo o seu território** (o ocupante já usa a terra e as jazidas); a posse definitiva vem na paz com **Ceder o ocupado**; a paz branca devolve tudo. (Substitui a cessão de células ocupadas de §6e.)

**Revolta (substitui a separação instantânea):**
- Cada cidade tem uma **% de revolta** (o inverso da lealdade) com os **motivos e o peso de cada um** visíveis no tooltip: distância à capital além do alcance da coroa, cultura diferente, legitimidade, reino grande demais para o estágio, terra fragmentada/ilhas, ligação por rio/Veio/Rota da Coroa, guerra, padrão de vida, impostos, guarnição, Casa do Governador, orçamento da Corte, alívio de imposto.
- **Ícone na placa da cidade:** amarelo = risco; vermelho = levante iminente.
- **Mapa "Revolta":** cada território pintado de **verde** (tranquilo; quanto mais verde, mais calmo) a **vermelho** (quanto mais vermelho, mais perto do levante).
- **Levante:** quando a revolta fica crítica por tempo bastante, a cidade **se levanta** (sem sorteio na adesão): nasce uma nação rebelde e uma hoste rebelde com **5% a 20% da população** da cidade (pela força da revolta), e começa na hora uma **guerra de independência** contra o reino. **Cidades vizinhas aderem por motivo** (revolta alta, a até ~160 km de uma cidade levantada, sem guarnição; cultura igual à dos rebeldes pesa a favor); o aviso diz quem aderiu e por quê.
- **Fim do levante:** se as hostes rebeldes são destruídas e o reino retoma as cidades, a revolta **perde** e as cidades voltam ao reino (revolta baixa por um tempo). Se a revolta resiste (paz assinada ou o reino desiste depois de alguns anos), ficam independentes **só as cidades levantadas** (a de origem e as que aderiram).
- **Administração (para segurar as cidades afastadas):**
  - **Orçamento da Corte** aumenta o alcance da coroa (em dias); no vermelho o alcance encolhe.
  - **Casa do Governador** (nova obra, Vila ou maior): a cidade e as vizinhas (~200 km) contam a distância a partir dela, não só da capital.
  - **Guarnição:** uma hoste própria parada na cidade reduz a revolta e o tamanho de um levante.
  - **Alívio de imposto** por cidade: menos receita, menos revolta.
  - **Rotas da Coroa** ligando a cidade à capital contam como ligação (como rio/Veio).
  - A IA usa as mesmas ferramentas.
- **Números da implementação (ajustáveis):** amarelo a partir de 55% de revolta, vermelho a partir de 75% (lealdade < 25); o levante vem após **5 anos** no vermelho; adesão com revolta ≥ 60% (≥ 50% se for a mesma gente dos rebeldes), a até 160 km e sem guarnição; esmagado, o levante deixa as cidades calmas por **20 anos**; a coroa desiste (independência) após **5 anos** de guerra; numa guerra distante (sem hostes) a coroa tenta esmagar o levante uma vez por mês, com chance maior quanto mais gente tiver. Corte: alcance × 0,7 (orçamento 0) a × 1,3 (100%), × 1 no padrão (60%). Casa do Governador: Vila ou maior, sem Ideia, pedra 80 / madeira 40 / ferramentas 15 / obra 150, nível único. Guarnição: hoste própria parada a até ~22 km da cidade. Alívio de imposto: a cidade paga 40% da capitação e do imposto de produção. A IA liga o alívio com revolta ≥ 66% e desliga com ≤ 40%, pede a Casa do Governador em Vilas longe da capital e manda uma hoste ociosa para a cidade mais inquieta.

## 6g. Estágios pela população total — decisão do usuário, 2026-12-04

- **Pedido:** o povo evolui de Bando até Reino pela **população total da civilização** (cidades + campo, o número "Gente"/"Povo"), como já acontece com as cidades, e não pelo número de cidades. Motivo: com a regra dos 100 km entre cidades, 10 assentamentos ficaram raríssimos (só ~15 reinos em 300 anos).
- **Tribo:** igual (assentado, 2 mil pessoas).
- **Chefia:** **30 mil pessoas** no total + legitimidade 40. Sai a exigência de 3 assentamentos.
- **Reino:** **110 mil pessoas** no total + capital Vila de 5 mil + **escrita** (mantida, decisão do usuário) + legitimidade 45 + 100 anos de idade (ou filho de reino). Sai a exigência de 10 assentamentos.
- **Império:** igual (1 milhão de pessoas e 2+ culturas ou 30+ assentamentos súditos).
- **Rebaixamento pela mesma régua:** Reino ou Chefia só cai um estágio depois de **25 anos seguidos abaixo de 70%** do seu limite (77 mil para Reino, 21 mil para Chefia).
- **Reinos do início e o povo do jogador** nascem Reino com bem menos gente (22–48 mil): só voltam a Chefia se ficarem com uma única cidade.
- **Secessões e levantes** nascem Chefia se as cidades que saem somam ao menos metade do limite de Chefia (15 mil); senão, Tribo. A união tribal vira Chefia ao somar 30 mil.
- **Calibragem (sim 300 anos, seed A7F3):** 40 reinos vivos ao fim (meta ~40); com 80 mil eram 86, com 100 mil 52, com 120 mil 28. Desde que toda a IA coloniza (§6h.1, 2026-12-05) eram **~47 reinos**; com a economia da IA nos reinos distantes (obras abstratas e comércio, auditoria de 2026-12-05) são **~60–65 reinos**. Decisão do usuário (2026-12-05): **muitos reinos é bom**; não há teto, só se evita um mundo sem chefias/tribos.

## 6h. Filas de produção à vista — pedido do usuário, 2026-12-04

- **Ao lado (à esquerda) da placa de cada cidade sua:** um medalhão com o ícone da unidade (ou navio) que a cidade está produzindo agora, com um anel dourado que enche conforme o progresso e um selo "+N" quando há mais itens na fila. Passar o mouse mostra a fila inteira com os dias que faltam. Ao terminar, o medalhão some (ou passa ao próximo item).
- **Painel "Obras" no canto superior direito**, na mesma coluna de Unidades e Diplomacia (recolhível como eles): para cada cidade com prédios em construção, o nome da cidade e cada obra com o nível que está sendo erguido, barra de progresso e tempo estimado. Clicar numa linha abre a janela da cidade e voa até ela.
- O progresso das obras passa a ser real (antes o lote mostrava só "em obra 0%"): obra feita ÷ obra do nível. O tempo estimado usa a obra por mês da cidade, que gasta nos lotes em ordem.
- Só para as cidades do jogador; nada muda na simulação.

### 6h.1 Correções do mesmo dia (pedidos do usuário, 2026-12-04)

- **Motivo da jazida = motivo da ordem:** o cartão da cidade não adivinha mais se uma jazida serve; ele mostra o veredito da própria simulação (o mesmo que aceita ou recusa a obra): ao alcance, em uso por esta cidade, em terra livre, em terra de outro reino, esgotada, precisa de Ideia, só no Saara Verde, ou **já é explorada por <cidade>** (cada jazida serve a uma obra só). Uma cidade recém-fundada calcula a sua lista na hora, sem esperar o primeiro mês.
- **Geografia de cidade-estado (revolta):** a força "Costa recortada, ilhas e serras" mede só o relevo recortado da costa e das serras; **costa reta não conta** (antes quase toda cidade litorânea do Velho Mundo levava +60), a ligação com a capital por rio, Veio ou Rota da Coroa **corta pela metade**, e ela **não tem nada a ver** com o território da cidade ainda não encostar no da capital.
- **Guarnição na hora:** a guarnição é lida das hostes paradas no momento (não de um índice diário), então vale assim que a hoste para, mesmo com o jogo pausado. Só tropa com 100 homens ou mais conta; colonos e exploradores não.
- **Margem de rio é terra de fundar:** no **Ermo do deserto** (Saara), a célula a até 2 células (~70 km, Chebyshev) de um rio de nível 4+ deixa de ser Ermo (o rio da simulação corre 1–2 células fora do rio desenhado; o Ermo do Saara cai de 4.410 para 4.304 células; os Ermos de floresta e taiga não mudam: só a várzea, como antes). A **guarda de 260 km** dos Rascunhos não cobre a margem de um **grande rio** (nível 6+, até 2 células dele) a **mais de 120 km** do Rascunho. A recusa de fundação se separa em água/gelo, Ermo e guarda de Rascunho (com nome e distância), vale já na ordem de Mover os colonos, e a dica do cursor usa a mesma máscara da simulação. A máscara não é salva: ela se refaz ao carregar, dos Rascunhos salvos.
- **Avisos só do que se vê:** notícia de lugar sob as nuvens, ou que nomeia um povo ainda não conhecido, não vira aviso nem som (fica só na Crônica); o que envolve o povo do jogador sempre chega; fenômenos do céu e das eras (Lacuna, Minguante, eclipse, Silêncio, Saara) valem para todos.
- **Comida sustenta gente:** o teto de população de uma cidade de reino detalhado não fica abaixo da gente que a própria comida dela sustenta (sem fome, um mês de comida no celeiro, produz ao menos o que come; até 1,5× com sobra). Antes, aldeias iniciais de 1.200 em terra pobre (o teto da terra dava ~950) encolhiam com o celeiro cheio.
- **Fileira de avisos:** os medalhões de aviso correm na linha dos botões do reino, do fim deles até perto da coluna da direita, e cabem **tantos quanto a largura da tela** permite (19 numa tela de 1600 px, 4 num celular deitado); o resto espera em "+N avisos".
- **Cartão da feira com o estoque:** no modo de mapa **Feiras**, um clique na região colorida de uma feira (longe das cidades; cidades e unidades têm prioridade, e num clique sobre várias coisas a feira entra por último na lista "Neste ponto") abre o cartão dela na página **Estoque**: o mesmo quadro do estoque nacional (estoque, produção, consumo, saldo, meses de estoque e tendência por bem, agrupados, com os mesmos tooltips), somando só os celeiros das cidades daquela feira, com a lista dessas cidades no topo (clique abre a cidade). A outra página, **Mercado**, é a janela de preços e centralidade de antes. A tendência da feira é juntada pela interface mês a mês enquanto o jogo está aberto (a simulação só guarda a série do reino). O Livro de Contas → Estoque também escolhe uma feira em "Mostrar". Feira estrangeira conhecida: o Estoque mostra só o depósito dela com oferta e demanda, quando a simulação manda; sem isso, só o Mercado. Nada muda na simulação.
- **Cores da terra para o colono (estilo mapa de fundar):** com um colono do jogador selecionado, a terra ganha uma camada transparente: **verde** onde se pode fundar e a terra sustenta a aldeia de 1.000 (capacidade de Aldeia = comida da terra × 1.500 × fator da era × 0,32 × √2; verde mais forte em terra mais rica), **amarelo** onde se pode fundar mas a terra sustenta menos de 1.000 (a aldeia encolhe até lá, salvo as fazendas a alimentarem), **vermelho hachurado** onde não se funda (água, gelo, Ermo, guarda de Rascunho, terra de outro reino, 100 km de qualquer cidade). A simulação manda a comida da terra uma vez com o mundo (`landFood`); a dica do cursor diz quantas pessoas a terra sustenta. Só a terra do jogo é pintada (o mar não).
- **A IA coloniza (pedido do usuário, 2026-12-05):** antes só os vizinhos de marcha do jogador mandavam colonos (os outros reinos cresciam só pelas aldeias-filhas abstratas da sociedade), num sorteio anual de 25% com busca de lugar a 3–6 células da Vila (achava lugar em menos da metade das vezes) e qualquer exploradores ou colono parado contava como "já tem coluna", bloqueando o reino para sempre (uma coluna recusada na chegada nunca saía do lugar). Agora **todo reino da IA** (tribo ou acima, em paz) coloniza com colunas de verdade: sorteio anual de 2,5% (tribo), 4% (chefia), 5% (reino/império) × um **temperamento** fixo do povo (0,7–1,3); exige uma Vila com 3 mil+ pessoas, Riqueza ≥ 80, Autoridade, comida sem déficit, revolta média ≤ 45%, Tesouro que não esteja sangrando e o reino abaixo da capacidade de cidades do estágio (a mesma régua das aldeias-filhas). O lugar é a melhor célula de terra **verde** (sustenta a aldeia de 1.000 e tem Campos > 0%, a mesma régua `landCampos` das cores de fundação) a 3–10 células (~120–390 km) da Vila, livre ou do próprio reino, pontuada pela comida da terra (+25% à beira de rio de nível 4+, +10% na costa, menos com a distância) e conferida com a **mesma checagem de fundação da ordem** (100 km, jazida, Ermo, guarda de Rascunho, terra alheia); escolhe entre as 3 melhores por sorteio. Coluna parada (recusada, sem caminho) procura outro lugar no ano seguinte; sem lugar, volta para casa e se dissolve (um colono parado numa cidade de chefia+ fica para a marinha levar além-mar). Resultado (sim 300 anos, A7F3): fundações por colonos 142 → 834, colunas com ~1,2 plano cada; reinos ao fim 40 → 48. Depois da revisão (chances baixadas e Campos > 0%): colônias 778, 47 reinos e 2 impérios; no mesmo código-base sem colonização da IA seriam 43 reinos e 1 império, então a colonização soma ~4–6 reinos.
- **Terra da cidade recém-fundada e cor de fundar = cartão (2026-12-05):** a "Terra ao redor" de uma cidade só era calculada no primeiro mês dela na economia; até lá o cartão (e a IA) liam a vaga vazia ou com os bytes da cidade anterior da mesma vaga, e uma aldeia fundada no Nilo aparecia com os sete chips riscados e todas as Extrações recusadas. Agora uma cidade ainda não adotada tem a terra calculada na hora pela mesma regra (só leitura, sem mexer no estado). A camada de cores do colono e a dica do cursor leem os **Campos** da aldeia que nasceria em cada célula pela mesma regra da economia (`landCampos`, enviado uma vez com o mundo): verde exige Campos acima de 0%, e a dica mostra o **Campos %** que o cartão vai mostrar. Aldeia na beira do Nilo: Campos 46–71%, Pesca 100%, Barro 24–81%, Rocha 27–47%.
- **A IA explora de verdade (2026-12-05):** antes só chefias ou acima, um explorador a cada ~6 anos, no máximo **12 grupos da IA no mundo** (média de ~10 em campo para ~400 povos) e destinos sorteados ao acaso: quase nunca um passava perto do jogador, e 7 em 8 pernas não encontravam ninguém. Agora: uma vez por ano cada **tribo, chefia, reino ou império** da IA olha se há povo (não bando) que ainda **não conhece** com cidade a até **900 km** da capital, **na mesma massa de terra** (estreitos não contam: a pé não se cruza o mar) — se houver, encomenda um explorador na capital (no máximo **1 em campo**; reinos e impérios **2**; **32** grupos da IA no mundo). Os batedores seguem em pernas de 150–350 km rumo à **cidade desconhecida mais próxima** e a conhecem ao chegar a ~180 km (visão); voltam e se dissolvem na cidade quando **não resta ninguém por conhecer** ao alcance, quando caem abaixo de 60% dos homens ou depois de **4 anos** em campo; um grupo que não consegue voltar (sem caminho, fora da própria terra) se perde. Na fila de rotas da IA, com pouco orçamento, hostes e colonos planejam antes dos exploradores. O que a exploração dá à IA: **conhecer povos** (listas, tratados, comércio, guerra) e, desde o "Mapa conhecido da IA" abaixo, **conhecer terra** para colonizar. O jogador vê os exploradores da IA como qualquer unidade quando estão perto das suas terras ou unidades.
- **Mapa conhecido da IA (pedido do usuário, 2026-12-05: "a IA explorar é extremamente importante para compartilhar mapas e ela decidir onde quer colonizar"):** cada povo tem um **mapa conhecido** grosso: 1 bit por bloco de **4×4 células** da simulação (~156 km N-S; 256×128 blocos = **4 KB por povo**, ~1,6 MB para ~400 povos na memória; no save só os bytes não nulos, ~50–150 bytes por povo). **Nasce** com as terras em volta das suas cidades (blocos com o centro a até **220 km** de cada cidade, o mesmo alcance do início do jogador) e herda o mapa do povo de onde saiu (o povo-mãe: secessão, colônia que vira reino); **cresce** com a visão das suas unidades enquanto andam (explorador 180 km, hostes 60–110, colonos 60, frotas 70; blocos com o centro a até visão + 60 km), uma vez por ano com o próprio território e os 220 km em volta de cada cidade, com as cidades (220 km) de todo povo que se **revela** a ele (qualquer tratado, guerra, aliado chamado) e com o **compartilhar mapas**. Bandos têm mapa só do que seus guerreiros veem (não colonizam). **Colonizar:** a IA só pesa células de blocos que conhece (a mesma régua verde de antes, anel de ~120–390 km). Se o sorteio do ano passa e ela **não conhece lugar verde**, faz um **pedido de terra** por 6 anos em volta da Vila que quer crescer: a cada ano tenta de novo sem novo sorteio, e o explorador (a regra anual de §6h.1 passa a valer também com esse pedido, mesmo sem povo desconhecido) vai para o **bloco desconhecido mais próximo** dele dentro do **anel de colônia** da Vila (as mesmas 10 células de `colonySite`, ~120–390 km, com 2 células de folga) e a até 900 km da capital, na mesma terra firme, cujo melhor terreno é terra de lavoura livre ou do próprio povo (fora de Ermo); uma cidade desconhecida só tem prioridade se estiver a menos da metade da distância. O que o explorador vê entra no mapa e a colônia vai para lá. **Compartilhar mapas:** na assinatura e depois uma vez por ano (1/12 dos pares por mês) os dois mapas viram a **união** dos dois. A IA dá ao tratado **+1 por 6 blocos de terra** que o outro conhece e ela não (máx. **+10**) na soma relação + interesse, ao propor e ao aceitar (também quando o jogador propõe; o cartão diplomático mostra a margem com isso). **Jogador:** com mapas compartilhados, o mar de nuvens se abre sobre os blocos que o parceiro conhece (blocos inteiros, ~156 km), e a IA ganha o mapa do jogador (o que as cidades, terras e unidades dele viram, na mesma régua). Saves antigos carregam: o mapa é semeado das cidades e territórios de cada povo e das cidades dos povos que ele já conhece. Resultado (sim 300 anos, A7F3, bot): colônias 778 → **826**, reinos 47 → **47**, impérios 2 → 2 (não caiu); colunas para terra achada por exploradores **85** contra **567** para terra conhecida por cidades, unidades, tratados e mapas; pernas de explorador para terra **1,2 mil** contra **74 mil** para cidades; ~9,5 mil fusões de mapas (20 mil blocos ganhos); terra conhecida média ao fim: tribo 1,3%, chefia 1,5%, reino 2,1%, império 4,2% da terra do mundo.
- **Exploração por mar (2026-12-05):** uma chefia, reino ou império da IA com porto, em paz, com uma frota parada que leva gente, rola por ano (35%) mandar um explorador por mar: alvo = a cidade mais próxima de um povo que ele não conhece em **outra terra firme** (ilha, outro continente) a até ~900 km do porto; sem ela (ou sem rota), o bloco desconhecido do seu mapa conhecido em outra terra firme a até ~700 km. Só parte se há desembarque em terra livre (ou sua) perto do alvo e uma rota que o barco mais limitado faria (águas fechadas recusam). Usa o mesmo plano da frota das colônias (juntar/embarcar/navegar/desembarcar/voltar); sem explorador perto do porto (~250 km), encomenda um ali (um explorador novo sem nada a achar na própria terra espera 60 dias por isso antes de se dissolver; o que está no plano não se dissolve). O batedor vai até a beira da água junto da frota para embarcar; rota recusada no caminho, desce de volta no porto. Em terra, ele caça os povos desconhecidos em volta de onde está e, sem nenhum, percorre a terra por até 540 dias; depois se dissolve lá. No máximo **1 por povo e 12 no mundo**. Sim (A7F3 300 anos, bot): ~100 viagens (2 / 43 / 54 por século), ~70 desembarques, +225 povos conhecidos e +740 blocos de mapa nos 2 anos após cada desembarque.
- **Exército da IA (auditoria, 2026-12-05):** a IA recruta só em **guerra de verdade** (guerras abstratas não levantam hostes), uma unidade por mês na capital, mantendo **linha 50% / atiradores 30% / choque 20%** (o papel mais em falta primeiro) com a **melhor unidade que as Ideias liberam** e o tesouro paga 2× (linha: Falange › Lanceiros › Guerreiros; atiradores: Arco Composto › Arqueiros; choque: Cavalaria Pesada › Carros › Cavaleiros › Arqueiros Montados). Antes um erro de paridade fazia escolher sempre Arqueiros. **Táticas:** a hoste não mira cidade já ocupada pelo próprio lado nem destino que a ordem recusaria (fronteira fechada, lugar vetado); sem cidade ao alcance vai à capital inimiga livre, à hoste inimiga mais próxima ou a qualquer cidade inimiga livre. **Guarnição:** fora de guerra de verdade, uma cidade em revolta crítica há **6 meses** recebe a hoste ociosa mais próxima (checado todo mês; antes 12 meses e por trimestre) e, sem hoste por perto, recruta ela mesma uma unidade barata (Lanceiros; abaixo de Vila, dois bandos de Guerreiros) se o tesouro aguenta; uma guarnição pequena não se desfaz enquanto a cidade está inquieta. Fora de guerra de verdade, acima do suprimento ou com o tesouro sangrando (< 100), uma hoste ociosa por mês volta para casa e se dissolve (nunca a guarnição). Resultado (sim 300 anos, A7F3, bot): cidades críticas guarnecidas 19% → **63%**; hostes paradas em guerra real 56% → **36%**; guerras reais sem batalha 54% → **41%**; batalhas 901 → **958**; cercos recusados por "inválido" 173 → **0**; movimentos da IA recusados por fronteira/veto milhares → **0**.
- **Economia da IA (auditoria, 2026-12-05):** (1) **Estaleiro:** um reino que conhece a **Galé** encomenda, uma vez por ano se o Tesouro tem 12 meses de folga, um Estaleiro no porto principal (a capital costeira Vila+ com lote livre, senão a maior Vila costeira com lote livre; um por reino), e a capital guarda um lote para ele; com estaleiro, a marinha da IA faz **um navio de guerra a cada dois** também em paz (Galé Grande/Galé antes da Barca). (2) **Instituições:** 1 lote em 3 de cada cidade fica para instituições escolhidas pela necessidade: Casa do Governador (revolta, lealdade < 40), Armazém (fome ou grão em falta), Mercado (sede de Feira), Porto (costa), Escola (Vila+), Estrada (fora da capital), Templo (lealdade < 60); o lote reservado espera enquanto a instituição puder ser feita ali, o Tesouro a pagar e os básicos já estiverem de pé (sem desistir quando faltam bens), e **investidores privados das cidades da IA não ocupam os lotes ainda devidos às instituições**; a obra de instituição da IA usa o **estoque nacional** (com frete); em mês alternado a cidade com 2+ lotes **sobe um nível** de um lote antes de abrir outro. (3) **Reinos distantes (nível 0, economia agregada):** uma vez por ano compram **obras abstratas** (níveis por cidade, até 8; cada nível +3% da produção agregada; custo 15 × (nível+1) por 1.500 pessoas, pagos com até metade do Tesouro acima de 6 meses de renda); ao virar vizinho detalhado (nível 1) as obras viram **lotes de verdade** (básicos, templo, armazém, nível 1 + obras/3, um lote livre). (4) **Comércio:** reinos distantes também propõem tratados de troca entre si (um olhar a cada 3 anos, escalonado); a IA aceita Rotas da Coroa com origem que tenha 1,25× o uso do destino (era 2×) e frete até 80% do preço (era 60%). (5) O orçamento da marinha da IA usa se o reino tem cidade costeira. (6) **Pesquisa por necessidade:** em guerra a IA põe na fila o próximo passo rumo ao **Ferro** (Cobre, Bronze, Alavanca, Metalurgia), na costa rumo à **Galé** (Barco a Remo, Cobre, Vela, Bronze); a escolha comum pesa a Escrita (chefia+) e os metais. Resultado (sim 300 anos, A7F3, bot): Galés feitas pela IA **0 → 54**; tratados de troca assinados **4 → 276**; obras abstratas médias dos reinos distantes **2,2 níveis**; instituições em cidades detalhadas da IA: Estrada 7, Mercado 1, Escola 1 (antes só 1 Casa do Governador).
- **Guerra da IA com frente (2026-12-05):** (1) a IA só declara guerra de verdade a quem alcança: capitais na mesma terra firme, ou uma frota que leve tropa além-mar; (2) a hoste nunca mira cidade nem hoste além da água (sem caminho a pé ela ficava parada replanejando; o além-mar é das expedições da marinha); (3) chegando a uma cidade inimiga, com ou sem muralha, põe cerco (o cerco automático só valia com hoste inimiga em campo); (4) hoste sangrada (abaixo de 35% dos homens) que descansou até moral 0,7 volta à luta; (5) hoste em marcha não troca de rota enquanto o fim dela fica a até 25 km (ou 1/4 do caminho) do alvo novo; (6) reino em guerra de verdade **sem hoste nenhuma** recruta duas unidades de uma vez e em qualquer mês; (7) **Milícia:** reino da IA em guerra de verdade sem hoste, com cidade cercada pelo inimigo ou hoste inimiga a até 60 km dela, arma 20% da gente da cidade (até 5 mil; nunca abaixo da menor hoste do estágio nem de 100 homens), uma vez por mês; a gente da milícia volta para casa quando ela se dispersa (como a leva); (8) **Guerra sem frente:** entre dois povos da IA, se nenhuma hoste nem capital de um lado está na mesma terra firme que uma cidade do outro e nenhuma expedição naval está em curso, a guerra acaba em paz branca depois de 120 dias (não vale para levantes, que têm regras próprias de fim). Resultado (sim 300 anos, A7F3, bot, `--verify` e REPLAY OK): hostes paradas em guerra real 66–68% → **25–27%**; guerras reais sem batalha 56% → **47–48%** (cerca de 1/3 delas são guerras além-mar sem desembarque, encerradas pela regra 8; quase todo o resto é guerra contra tribo em que a hoste atacante nunca chegou a 60 km de uma cidade do defensor); batalhas 962 → 1.011, cercos caídos 261 → 314.
- **Controle de unidade único (pedido do usuário, 2026-12-05):** hoste e frota são a mesma `Unit` na interface (`src/ui/hud/unit.ts`; `LandUnit` e `NavalUnit` só dizem como pedir a rota e quais ordens movem e param). A frota se move **exatamente como a hoste**: o 1º clique no mar mostra a prévia da simulação (consulta pura `fleetRoute`, com o mesmo traço, cores, medalhões e flâmula de tempo da hoste, e o tempo também no cartão da frota); o 2º clique no destino, **OK** ou Enter confirma (`moveFleet`); recusa de mar fechado ou mar aberto aparece já na prévia. **Clicar de novo na unidade selecionada** (hoste ou frota) cancela o destino: primeiro a prévia; se ela está a caminho, para onde está (`stop` / `stopFleet`); no celular, sem destino, o toque a solta. O **botão direito** no mapa solta a hoste ou a frota (e apaga a prévia). Desembarcar segue com o toque na praia e a confirmação no mesmo ponto.


## 7. Guerra (M2)

- Exércitos são tokens livres. Tocar → tocar destino → prévia da rota curva (string-pulling + Catmull-Rom) com ETA, trechos coloridos (atrito vermelho, embarque azul, travessia de rio âmbar) → tocar de novo para confirmar, ou arrastar.
- **Pathfinding** HPA* em clusters 32×32 sobre a mesma grade de custo; flow fields só para migrações. **Passos de montanha** detectados no relevo (nomeados, viram gargalos). Rios grandes só em vaus/pontes; rios rio-abaixo são vias rápidas. **Estradas de desejo** surgem onde exércitos e caravanas passam. Embarque na costa (2 dias, defesa ×0,5); mar aberto exige Ideia; ventos e correntes ±40%.
- Marcha: 15 km/dia (Aurora) → 25 km/dia, ×1,6 em estradas.
- **Zona de controle** 20 km + 5 km/10k homens (máx. 60). **Posturas:** Marcha, Defender, Guardar área, Saquear, Seguir.
- **Bolha de batalha** (1–6 dias de jogo, reforços entram), resolução diária tipo Lanchester, moral, perseguição; **cartão de batalha** animado em 3 atos com 2 decisões: **Comprometer reservas** ou **Recuar**. Batalhas viram marcos com nome ("Batalha do Vau Cinzento").
- **Cercos:** HP de muralha, comida da guarnição, fome × assalto × surtida; anel de tendas.
- **Suprimento** por Dijkstra a partir das cidades; 30 dias de comida, depois forragem; terra saqueada fica esgotada. **Estações reais** por latitude (neve, rios congelados, monções).
- Anti-APM: limite de exércitos (2 + 1 por era), ordens persistentes, delegação a generais, pausas automáticas.
- **Prodígios** no cartão de batalha (Tormenta, Tremor).

---

## 8. A Lore (cânone)

### A criação
Antes do tempo só existia a **Iomar**, um mar de tinta viva e sem forma que sonhava. Um gesto, a **Primeira Linha**, separou a água do céu; o mundo é o que secou dessa tinta. O que ainda está molhado é o **Lume** — uma luz líquida que, no mapa, aparece como **folha de ouro**. É isso que os mortais chamam de magia.

### Nascentes e Veios (Terra real)
| Nascente | Onde | Domínio |
|---|---|---|
| **Fornalha** | vulcões | fogo, forja |
| **Encontro** | confluências de grandes rios | fertilidade, cheias |
| **Agulha** | grandes picos | céu, visão |
| **Fenda** | rifts (Vale do Rift, Baikal, Mar Morto) | profecia |
| **Véu** | auroras acima de ~60° | pulsa no inverno real |
| **Cicatriz** | crateras de impacto reais | **Lume Forasteiro**: veio de fora, poderoso, marca a linhagem como *Manchada* (visões de algo lá fora, nunca mutação física) |

**Veios** ligam as Nascentes ao longo de rios e falhas tectônicas — são as estradas mágicas da era (influência e exércitos andam mais rápido sobre eles). **Ermos** (Amazônia, Congo, taiga, Saara Verde) são as regiões mais selvagens. Nascentes saem de tipos de relevo, nunca de listas de santuários reais.

### Os deuses
- **Numes:** nascem quando um povo cultua uma Nascente por gerações e o Lume se coagula num deus. Nome na língua do povo + epíteto em português ("Ormah, Senhora das Marés"); cada Nume tem uma **constelação** no céu noturno. **Cisão** acompanha as mudanças sonoras (*Tarvu* → *Tervo* / *Darú*; heresia vira casus belli). **União** gera sincretismo (*Tarvu-Isel*). **Conquista** rebaixa o vencido a servo ou demônio. **Esquecido** vira **Nume Apagado**, que assombra ruínas. **Vigor** = soma do campo de Fé. Fé atravessa fronteiras.
- **Sem-Nome:** correntes da Iomar que ninguém cultua — terremotos, marés, tempestades. Só apaziguáveis.
- **Semideuses:** heróis/fundadores em apoteose; o túmulo emite Fé.
- **Rei-Nume:** o chefe da dinastia pode se proclamar divino (perda de autoridade por distância cai pela metade dentro do campo do culto; herdeiro sem **Mandato** abre crise).

### Rascunhos e Ermos
**Rascunhos** são criaturas que a Iomar esboçou e nunca terminou — no mapa, iluminuras que fugiram da margem: **Serpe-Abissal** (afunda colônias costeiras), **Colosso de Basalto** (dorme nas cordilheiras, acorda com Tremor), **Vurme Ígneo** (voa entre vulcões, queima colheitas), **Lobos-Tormenta** (correm com as hordas da estepe), **Ilhamar** (baleia do tamanho de uma ilha; dá para fundar cidade nas costas). Bloqueiam a colonização: **matar** (Legado, mas a região perde Lume), **domar** (guardião ou unidade única) ou deixar.

### O preço da magia
**Esgotamento** (o núcleo extrai mais e esgota mais rápido; Nascente apagada por décadas), **Saara seca junto com o Lume**, **Borrão** (magia demais deforma fronteiras e terreno), **Fome divina** (deuses fracos exigem sacrifícios), **Manchado**, **Refluxo** (quanto mais o mundo é povoado, menos Lume no total).

### Prodígios (custam Lume + Fé, recarga em dias de jogo; só ao alcance de Nascente/Veio seu)
| Prodígio | Efeito | Preço |
|---|---|---|
| Colheita Abençoada | mais comida; anula fome da seca | esgota a Nascente local |
| Tormenta | dispersa e desgasta frota inimiga | pode virar para a sua costa |
| Tremor | derruba muralhas num cerco | danifica tudo no raio, inclusive o seu |
| Profecia | revela o próximo grande evento 1 ano antes | vizinhos descobrem seu profeta |
| Chuva no Deserto | atrasa o Saara secar | custo altíssimo |

**Escolas de magia são Ideias** (Astromancia, Geomancia, Hidromancia, Escrita Viva). **Engenho** = Ideias sem Lume (alavanca, metalurgia, calendário, irrigação), fracas antes do Ano 0 e as únicas que sobrevivem a ele; quem as espalha é o culto herético das **Mãos Nuas**. **Maravilhas** sobre Nascentes (Torre dos Mil Olhos, Escadaria do Céu, Farol de Lume) viram ruínas depois do Ano 0.

### Calendário e contagem regressiva
Calendário **a.S./d.S.** (antes/depois do Silêncio). O jogador vê a contagem; as civs não.

| Ano | Evento |
|---|---|
| 4000 a.S. | Lume no auge |
| 3500–2500 a.S. | O Saara Verde seca |
| ~1200 a.S. | **Grande Colapso** — o Primeiro Refluxo |
| 500 a.S. | **O Minguante**: Nascentes apagam uma a uma; surge a **Lacuna**, um vazio no céu que engole estrelas |
| 300 a.S. | **A Elipse**: sábios desenham onde o deus vai descer (cone que se estreita) |
| 100 a.S. | **O Século Calado**: oráculos se calam um a um (cada um pausa o jogo); na última década as velocidades altas travam; no último ano só a vel. 1 |
| **Ano 0** | **O Silêncio** |

### O Silêncio (Dia 0)
- **O Silente** é o deus que vem. Nunca é desenhado: onde pisa, a maquete perde a pintura e volta ao **gesso branco**. Cada civ dá a ele um nome na própria língua. Sem forma humana nem iconografia cristã.
- Desce no **Marco Zero**: onde o Lume esteve mais concentrado no último século — um império muito mágico pode estar construindo o próprio Marco Zero.
- **A cena:** pausa, a interface some; uma linha de luz branca varre o globo em ~30 s; o ouro descasca e sobe ao céu; lápis-lazúli e vermelhão escorrem até virar sépia e tinta ferrogálica; Rascunhos petrificam em **Ossadas**; a constelação de cada Nume colapsa numa **estrela-lacre**; um coro para no meio da nota e sobra o arranhar de uma pena. O mapa termina como desenho técnico.
- **Desmandato:** teocracias perdem o mandato divino e se partem em sucessoras (mecanismos de nascimento já existentes). Magos viram **Sábios**.
- **Ouro que resta:** só os **Relicários** que guardaram Lume e as **Cicatrizes** (Lume de fora).
- **Juramento do Silêncio:** **Lembrar** (bônus futuro na busca cósmica), **Aceitar** (estabilidade durante o Desmandato) ou **Amaldiçoar** (Ambição eterna "Retomar o que foi Tomado").
- **Leituras (nunca respondidas):** o **Libertador**, o **Cobrador** (a magia era um empréstimo), o **Jardineiro** (podou a Terra para ela crescer sozinha). **Verdade oculta:** os Numes, inchados de fé, iam rasgar a página do mundo.
- **Fim do protótipo:** epílogo automático do Desmandato (~30 s, 0→10 d.S.), **Livro do Silêncio** (Crônica, Árvore das Nações, timelapse de 4000 anos terminando na varredura de luz), placar de Legado (*Sangue, Terra, Filhas, Memória, Fratura Resistida*). Gancho: a estrela-lacre do Nume da sua dinastia **pisca duas vezes** — *"Em 1950 d.S., alguém vai apontar um telescópio para ela."* O mundo pós-Silêncio é salvo como semente do próximo módulo.

### O arco completo (depois do protótipo)
| Era | Datas | Lore | Visual do mapa | Pele do Astrolábio |
|---|---|---|---|---|
| **Lume** | 4000 a.S.–0 | magia, deuses, fantasia | manuscrito iluminado com folha de ouro | ampulheta-astrolábio de ouro e lápis-lazúli |
| **Ideias** | 0–1200 | a necessidade gera invenção no lugar do problema; estudar Cicatrizes dá pesquisa | xilogravura e nanquim, sem ouro (só Cicatrizes e Relicários brilham) | clepsidra de bronze |
| **Velas** | 1200–1600 | o Lume teria fugido "para a borda do mundo"; navegações e colonização em massa | carta portulana, rosas-dos-ventos, linhas de rumo | astrolábio náutico |
| **Latão** | 1600–1870 | steampunk; máquinas queimam **Carvão-de-Nume** (Ossadas fossilizadas); trilhos e telégrafo encolhem dias de viagem; fuligem | cobre gravado, blueprint, manômetros | alavanca de latão |
| **Trovão** | 1870–1950 | guerras mundiais dieselpunk entre **blocos ideológicos procedurais**; a **Grande Bigorna** explora uma Cicatriz e o **Golpe da Bigorna** racha um lacre | mesa de guerra rebitada, propaganda, estática | tecla de telégrafo |
| **Solar** | 1950–2150 | o **Eco**: todas as Cicatrizes vibram apontando para o céu; solarpunk, Saara reverdece | holograma verde e ouro — **o ouro volta** | relógio de sol holográfico |
| **Bruta** | 2150→ | no cosmos, a **Iomar Bruta**: Sem-Nome do tamanho de nebulosas e os **Numes Exilados** — *os deuses da sua partida*, deformados por 2000 anos de lacre | carta estelar gótica em preto, osso e ouro sujo | pulsar |

**Era do Trovão:** tom de regime totalitário dieselpunk (comícios, propaganda, máquinas de guerra) contra aliança de nações livres a vapor — mas os blocos nascem do mundo procedural por um gerador de **Doutrinas** (eixos autoridade × abertura × fé no Progresso), ex.: "Hegemonia Fundida de Dravna" × "Pacto das Marés Livres" × "Assembleia dos Teares". Sem nações, ideologias ou símbolos reais (coerência com o mundo procedural; §86a StGB, Lei 7.716/89, regras das lojas). A tirania pode ser a *sua* dinastia; atrocidades entram na Crônica como consequência grave, nunca como bônus.

**Originalidade (regras):** deuses nascem de **lugar e fé** (nunca de emoções num reino caótico); a Iomar Bruta é um **mar**, nunca uma "dimensão"; o Lume Forasteiro dá visões, não mutação; nada de cometa anunciando deus (é a **Lacuna**); "Cicatriz" só para crateras; nunca "Rei Silente"; sem raça que colhe mundos.

---

## 9. Direção de arte — Era do Lume ("Maquete Iluminada")

**Conceito:** o mundo é uma **maquete pintada à mão** — a tinta da Iomar que secou em relevo — vista sobre a mesa. Cores saturadas, formas gordinhas e legíveis, peças grandes em relação ao terreno, luz quente. O **Lume** é a parte ainda molhada: ouro líquido que brilha. A moldura (HUD, título, Crônica, avisos) continua em **manuscrito iluminado**. Inspirado na legibilidade dos jogos de estratégia estilizados, mas com identidade própria: **nada de hexágonos, nada de copiar a cara de outro jogo**.

- **Paleta:** pigmentos saturados e harmônicos — verdes de malaquita, ocres e dourados de savana e deserto, azul-turquesa a lápis-lazúli no mar, neve branca com sombras azuis, vermelhão nos acentos, ouro do Lume. Sombras frias, luzes quentes. Legível numa tela de 6".
- **Terreno:** malha com **relevo real em volume** (ETOPO), exagero vertical que acompanha o zoom (cordilheiras viram cristas gordas e legíveis); sombreamento estilizado em faixas suaves + luz de contorno + oclusão de cavidades; textura de **pincelada** ancorada no mundo; encostas íngremes viram rocha com estratos; tintas por bioma × altitude × mês.
- **Neve e gelo** por mês (snowline com as estações, borda por ruído), gelo marinho sazonal. Em velocidades 4–5 as estações são suavizadas (passa-baixa ~2 s) para não piscar.
- **Água:** cor por profundidade (turquesa no raso, fundo visível perto da costa, lápis no fundo), ondinhas estilizadas animadas, **anéis de espuma branca** pulsando ao longo das costas, brilhos do sol; rios como fitas azuis com fluxo animado, largura por ordem.
- **Vegetação (miniaturas):** árvores estilizadas e grandes por bioma — copas redondas (temperado), cones empilhados (taiga), palmeiras, acácias-guarda-sol (savana), megacopas da selva, bétulas, arbustos e cactos no árido, tufos na tundra. Balançam com o vento, mudam com a estação (outono laranja/vermelho, coníferas com neve no inverno). No zoom Atlas a floresta é pintura de copa no chão; ao aproximar, as miniaturas surgem sem "pipocar". **Ermos** (Amazônia, Congo, taiga) são mais densos, escuros e com névoa.
- **Nascentes como monumentos de Lume:** Fornalha = vulcão com rios de lava dourada, brasas e fumaça; Encontro = redemoinho/lótus de luz na confluência; Agulha = agulha de cristal e ouro no pico com feixe ao céu; Fenda = rachadura de ouro com runas flutuando; Véu = cortinas de aurora verde-ouro (fortes no inverno real); Cicatriz = cratera com brilho **prateado-violeta** (Lume Forasteiro). Todas pulsam com bloom e têm **tamanho fixo no mundo** (proporcional ao relevo real, não ao zoom).
- **Veios:** rios de luz dourada no chão com partículas correndo; pulsam quando se gasta Lume; **congelam na pausa**.
- **Folha de ouro:** ouro com normal + especular guiados pelo sol e pelo **giroscópio**/ponteiro — inclinar o celular faz o ouro reluzir.
- **Nuvens:** nuvens fofas estilizadas advectadas por faixas de vento (alísios L→O, ventos de oeste O→L), com **sombra no chão**; grandes no Atlas, a câmera **atravessa** as nuvens ao entrar na Campanha e elas **somem no zoom próximo** (aparecem só no zoom alto). Cobertura segue a climatologia real: **faixa equatorial de cúmulos (ZCIT) presente**, tempestades nas latitudes médias, céu limpo sobre desertos subtropicais. **Sem furacões/espirais.**
- **Câmera e miniatura:** perspectiva de FOV estreito, a pino no Atlas e inclinando até ~45° no Campo (norte sempre para cima); **tilt-shift** (desfoque de miniatura) e névoa quente na distância.
- **Dia/noite:** terminador real pelo ponto subsolar (declinação ±23,44°) iluminando o relevo; o lado noturno fica azul-violeta, o Lume brilha mais e um **véu de céu estrelado** com as **constelações dos Numes** em ouro paira sobre a maquete **só no zoom alto (Atlas)** — ao aproximar, estrelas e constelações somem junto com as nuvens e a noite perto do chão é só luz (azul-violeta, Lume e velas acesas); templos e cidades acesos como velas (M1+). Relógio cosmético próprio que **acompanha a velocidade**: vel. 1 = 1 ciclo dia/noite a cada ~3 min; vel. 2 = 2× mais rápido; vel. 3 = 3× mais rápido; **vel. 4 e 5 = sempre dia e sem nuvens** (mapa inteiro iluminado, para leitura em ritmo alto). A troca entre velocidades é suave (o sol e as nuvens entram/saem com transição, nunca pulam); na pausa o ciclo congela.
- **Bordas do mundo:** norte e sul se dissolvem na Iomar — névoa/tinta viva que se move devagar. Volta leste-oeste sem emenda.
- **Desconhecido (M1) — mar de nuvens da Iomar (decisão 2026-11-29):** tudo o que a linhagem acompanhada ainda não explorou — **terra E mar** — fica coberto por um tapete de nuvens pintadas, fofas e opacas, a névoa viva da Iomar que ainda não secou (o mundo "ainda não foi desenhado" para aquele povo). Assim o jogador não deduz onde está pelo formato das costas: descobre os continentes. As nuvens têm identidade própria da maquete (algodão esculpido com topos cor de creme, sombras violeta-azuladas, bordas que ondulam devagar e um leve brilho de tinta/ouro nas margens), **não** copiam a névoa de nenhum outro jogo. Ao revelar, as nuvens se abrem e se desfiam para os lados (com som de vento e papel). Elas aparecem em **todos os zooms** (é camada de jogo; a regra "nuvens só no Atlas" vale para as nuvens de clima), também nas velocidades 4–5. Mar avistado: costa explorada + ~1 dia de viagem mar adentro; a navegação (M2) amplia. Rascunhos em terra não revelada ficam escondidos. O **gesso branco** fica reservado ao Silente (§8).
- **Efeitos:** tormenta como nuvem carregada com raios e chuva (sem espiral), tremor como rachadura na maquete, profecia como pincel pintando o mapa, carimbo de cera na pausa automática, cor escorrendo ao revelar terra.
- **Cidades (M1+):** miniaturas em **escala fixa** montadas por código a partir de peças por bioma e cultura (adobe e teto plano no árido, madeira no temperado, palafitas no alagado, pedra nas montanhas), tingidas pela paleta da civ. **Crescem com a população em 5 estágios** (acampamento → aldeia → vila → cidade → capital), construção por construção: andaimes, muralhas que surgem, templo do Nume, fumaça das chaminés, luzes à noite; plantações em patchwork ao redor que mudam com as estações; estradas que nascem onde se passa.
- **Exércitos (M2):** miniaturas pequenas em base redonda (escala fixa; só a partir de um zoom específico ganham leve aumento para seguirem clicáveis) com estandarte heráldico procedural e placa de força; marcha com balanço, poeira e pegadas; navios a vela. Alvos ≥44 pt.
- **Interface:** capitulares iluminadas, folha de ouro, lápis-lazúli; fontes OFL (IM Fell, Cinzel ou equivalentes); acentos pt-BR (ç ã õ).

## 10. Som

- **Música generativa por era.** Era do Lume: drone modal + coro em formantes + harpa/lira dedilhada em modo dórico/frígio, frases que respiram com o estado do mundo (guerra adensa percussão, paz abre espaço).
- **Ambiente por zoom e bioma:** ondas sobre o mar, vento nas montanhas, pássaros/insetos na terra, crepitar perto de vulcões; tudo com crossfade.
- **UI:** pausa = gongo grave + coro corta; retomar = sino que se abre; velocidade = notas de harpa ascendentes (uma por lua); aviso = carrilhão; pausa automática = **carimbo de cera** (baque + estalo); zoom entre faixas = farfalhar de pergaminho; hover/toque = tique de pena.
- **Momentos:** "Nasce um povo" (fanfarra de trompas de chifre + carimbo), Dia 0 (coro que para no meio da nota, silêncio, pena).
- Mixagem com volume mestre/música/efeitos, mudo, abafamento na pausa, pausa total quando a aba fica oculta.

## 11. Tecnologia

- **Next.js 16** (App Router) com `output: 'export'` → estático no **GitHub Pages** agora, **Vercel** depois (mesmo build). Página única do lado do cliente; nada de `window`/three.js no topo dos módulos.
- **three.js** (WebGL2; câmera perspectiva de FOV estreito que inclina com o zoom; terreno em malha com relevo deslocado no shader e LOD por blocos; miniaturas procedurais em `InstancedMesh`; pós-processamento leve: bloom do Lume, tilt-shift, gradação de cor). Peças são geradas em código (sem arte importada) e a cena é 3D por baixo, mas a leitura é de maquete vista de cima. React/DOM para o HUD, atualizado por `ref` + `requestAnimationFrame` (nada de estado React por tick).
- **Simulação** (M1+) em **Web Worker** com ArrayBuffers transferíveis (sem SharedArrayBuffer — GitHub Pages não define COOP/COEP). Determinística; o mesmo TypeScript roda headless em Node para o harness de tuning e, no futuro, num servidor.
- **Áudio:** Web Audio API procedural (sintese + ruído + convolução), destravado no primeiro toque.
- **PWA:** manifest (`display: fullscreen`, `display_override`, `orientation: landscape`), ícones, service worker gerado depois do `next build` sobre `out/` com cache versionado; `navigator.storage.persist()`. Android: `requestFullscreen()` + `screen.orientation.lock('landscape')` no botão "Jogar". iOS: instalar na tela de início, `viewport-fit=cover`, aviso "Gire o aparelho" (que pausa).
- **Hospedagem:** domínio próprio desde já (aprovado) — origem estável para saves (IndexedDB) e PWA. Enquanto o domínio não existir, `NEXT_PUBLIC_BASE_PATH=/<repo>` aplicado também a `fetch()` de dados, Workers, manifest e service worker. `.nojekyll` + `actions/deploy-pages`.
- **Pipeline de dados** (`npm run bake`, Node): baixa e checa dados brutos em `data/raw/` (fora do git), gera texturas e JSON em `public/data/` com `manifest.json`.
- **Orçamento mobile:** 60 fps alvo, 30 fps piso; render a min(DPR, 2) com resolução dinâmica; ≤~60 draw calls (instancing); ≤~1,5 M triângulos no celular; GPU ≤200 MB no M0; 30 fps quando pausado ou ocioso.

## 12. Créditos de dados
Natural Earth (domínio público) · NOAA ETOPO 2022 (domínio público) · Köppen-Geiger, Beck et al. 2018 (CC BY 4.0) · NOAA PSL: GHCN_CAMS, PREC/L e OISST V2 (domínio público, citação pedida) · listas de vulcões/crateras como fatos geográficos. Todos citados na tela de créditos.
