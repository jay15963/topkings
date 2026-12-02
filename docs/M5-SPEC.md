# M5 — Hostes, Mar e Diplomacia: spec técnica (Passada A)

Fonte do design: GDD §6c. Esta spec divide a Passada A entre **donos paralelos** com arquivos separados e fixa os contratos entre eles. A Passada B (marinha, estoque de frota, IA logística, criação de civilização) virá depois; não a implemente agora, mas deixe os tipos prontos para ela (`domain: "land" | "sea"`).

## Regras para todos os donos
- Código e comentários em inglês; textos do jogo em pt-BR; nomes canônicos do GDD §8.
- Determinismo: RNG com seed, nada de `Math.random()`/`Date.now()` na simulação. `npm run sim -- --seed A7F3 --years 1000 --crown bot --verify` deve continuar passando.
- Saves: quem muda estado salvo sobe a versão do seu codec; saves antigos podem começar um mundo novo.
- **Arquivos compartilhados** (`src/game/sim/types.ts`, `crownTypes.ts`, `protocol.ts`, `Simulation.ts`, `worker.ts`, `SimClient.ts`, `src/ui/hud/crown/crownStore.ts`, `src/ui/hud/hudStore.ts`, `src/ui/GameRoot.tsx`): só **acréscimos pequenos**, sempre relendo o arquivo logo antes de editar (outros donos editam ao mesmo tempo). Nunca reescreva blocos alheios.
- Sem `git`, sem `next build`, sem iniciar/parar servidor de desenvolvimento. `npx tsc --noEmit` e `npx eslint <seus arquivos>` são permitidos.
- Desempenho: total ≤ 0,42 ms/dia de simulação; nada por dia que seja O(reinos²) sem cache.
- Interface: PC primeiro (1280×720 até 1920×1080), bonita, animada e com som (use os sfx existentes). Todo número/termo novo usa `<Tip>` (contrato abaixo).
- Cada dono escreve ao final um relatório curto em `scratchpad` (caminho dado no prompt): o que fez, o que falta, contratos que mudaram.

## Contratos

### Pesquisa (`sim-research`, dono de `src/game/sim/ideas/*`)
- Árvore: as 24 Ideias atuais + as novas de unidades viram nós com `needs`. `research.points(polity)` por mês = f(letrados, Instrução, orçamento de educação). Bônus de difusão (frentes) até +75% no custo daquela Ideia.
- Ordem `{ kind: "research"; polityId; idea: number }` (fila de 1 + próxima). A IA escolhe sozinha.
- Snapshot: `research?: { current: number | -1; progress: number; cost: number; perMonth: number; known: number[]; available: number[]; spreadBonus: Record<number, number> }` para o jogador.
- `unitUnlocked(polity, unitKind): boolean` para `sim-units`.

### Orçamento (`sim-budget`, dono de `src/game/sim/economy/*`)
- Setores: `"army" | "navy" | "construction" | "education" | "court"`, cada um com nível 0–100% (padrão 60%). Ordem `{ kind: "setBudget"; polityId; sector; level }`; a IA ajusta.
- `econ.budgetLevel(polity, sector): number` (0–1) e `econ.budgetTier(polity, sector): "red" | "yellow" | "green"` (< 0,3 vermelho, < 0,5 amarelo; o padrão de 60% é verde).
- Soldo e manutenção das unidades: `econ.bookExternal(polity, "soldo" | "manutencao", amount)` e cobrança de bens via API que já existe para exércitos.
- Construção: ritmo das obras × nível; educação: Instrução e pontos de pesquisa × nível; corte: gastos da corte × nível.
- Snapshot do Orçamento ganha `sectors`.

### Unidades e suprimento (`sim-units`, dono de `src/game/sim/war/*`)
- Unidade: `{ id, kind, domain: "land" | "sea", men, wounded, maxMen, home: SettlementId, armyId }`. Tipos de terra: `lanceiros`, `arqueiros`, `cavaleiros`, (+ liberados por Ideia), `colono`, `explorador`.
- Ordens: `buildUnit {settlementId, unitKind}` (fila por cidade, custo em bens/Riqueza/mão de obra; colono tira população e mostra comida/mês), `splitArmy {armyId, unitIds[]}`, `mergeArmies`, `disbandUnit {unitId}`, `colonize {armyId|unitId}`. `raiseArmy` sai do jogador (a IA também passa a construir).
- **Suprimento:** limite por cidade = f(população) unidades militares; reabastece em cidade própria, aliada ou com fronteiras abertas. Barra por unidade/exército: `attrition: { tier: "red" | "yellow" | "green"; reasons: AttritionReason[] }` onde a cor é a **pior** entre suprimento e `econ.budgetTier(army)`. Vermelho perde ~0,5%/dia em feridos→mortos (lento); verde cura feridos.
- **Fronteiras:** antes de mover, `diplo.canEnter(polity, owner)` (própria, guerra, fronteiras abertas, aliado). Destino bloqueado → ordem rejeitada com motivo `closedBorder` para a UI mostrar.
- **Colono:** `colonize` funda aldeia via a função de colonização existente da sociedade; `coastal: boolean` no snapshot do colono.
- **Explorador e visão:** a cada dia chame `fog.revealAround(polity, lon, lat, km)` (explorador ~3× o raio). Exploradores também se desgastam.
- Snapshot: exércitos ganham `units[]`, `attrition`, `flag`, e a lista completa para o **painel de unidades**.

### Névoa (`sim-explore`, dono de `src/game/sim/world/fog.ts` e da revelação)
- `revealAround(viewer, lon, lat, km)`, `revealPolity(viewer, target)` (chamado por `sim-diplo` em tratado/guerra), `knows(viewer, polity): boolean` (descoberto).
- Snapshot: `known: PolityId[]` para filtrar listas e ranking.

### Diplomacia, ranking e eventos (`sim-diplo`, dono de `src/game/sim/crown/diplomacy.ts` e novos `crown/relations.ts`, `crown/ranking.ts`, `crown/events.ts`)
- Relações −100..100 por par (esparso), deriva mensal, interesses da IA (vizinho, rival, fé, cultura, poder).
- Tratados: `mapShare`, `openBorders` (mútuo), `alliance`, `portShare` (só o tipo, efeito na B); comércio continua na economia. Ordens: `improveRelations`, `proposeTreaty {targetId, treaty}`, `breakTreaty`, `callAllies {warId}`. Relutância: aceita se `relação + interesse > limiar`.
- Aliança: o aliado é chamado em guerra **defensiva e ofensiva**; recusa custa −30 de relação.
- `canEnter(a, b)`, `isAlly(a, b)`, `atWar(a, b)` para render e unidades.
- Ranking: pontuação mensal (exército, marinha, Ideias, padrão de vida, área, população, economia), faixas ouro 1–10, prata 11–32, bronze 33+. Snapshot `ranking: { id, score, rank, tier, known }[]` e `myRank`.
- Eventos de decisão: ~12 eventos com 2–3 escolhas e efeitos reais; snapshot `pendingEvent`; ordem `answerEvent`; o jogo **pausa** quando um evento chega (Lei do Tempo).

### Nomes e seed (`sim-names`, dono de `src/game/sim/society/naming.ts` e dos trechos de nome em `society/engine.ts`)
- Sem "Nova X" como padrão de colônia: raízes próprias, epítetos geográficos, títulos de Estado variados (Império, República, Principado, Liga, Confederação, Domínio, Grão-Ducado…) coerentes com o estágio. Filtro de palavrões e de nomes reais de países.
- `readSeed` em `GameRoot.tsx`: seed nova de 32 bits (8 hex) a cada mundo novo; `?seed=` continua funcionando.

### Bandeiras (`flags`, dono de `src/game/sim/society/flags.ts`, `src/ui/hud/flags/*`, `src/game/render/armies/flags.ts`)
- 500+ cargas/símbolos vetoriais procedurais (animais, plantas, astros, ferramentas, armas, arquitetura, formas abstratas), divisões, ordinários, bordas, brasões com escudo, coroas, combinações; `FlagSpec` versionado e retrocompatível; filtro contra símbolos reais. Componente `<Flag spec size>` mantém a API. Galeria de teste em `?flaggallery=1` (só desenvolvimento).

### Tooltips e Enciclopédia (`codex`, dono de `src/ui/hud/codex/*`)
- `import { Tip } from "@/ui/hud/codex/Tip"` → `<Tip term="riqueza">conteúdo</Tip>` ou `<Tip text="…">`; `import { Term } from "@/ui/hud/codex/Tip"` → `<Term id="desgaste">desgaste</Term>` (sublinhado, abre tooltip aninhado). Trava após 3 s, aceita o mouse, até 3 abertos.
- `src/ui/hud/codex/entries.ts`: verbetes `{ id, title, category, body (com [[termo]]) }` cobrindo **tudo** o que existe (Lume, Nascentes, economia M4, guerra, cercos, unidades, desgaste, diplomacia, pesquisa, orçamento, ranking…). Enciclopédia com busca e aba **Tutorial** (passos do começo do jogo). Botão próprio.
- **Escreva primeiro** `Tip.tsx` com a API acima (os outros donos importam).

### Casca da interface (`ui-shell`, dono de `src/ui/hud/*.tsx` do topo (TopBar, CivCard, NoticeStack, MenuPanel, MapModeToggle), `src/ui/hud/crown/CrownHud.tsx`, `crown/ArmyBar.*`, novos `src/ui/hud/shell/*`)
- Cartão do reino com bandeira (ou "?") + posição do ranking com moldura ouro/prata/bronze; abre a janela de Ranking.
- Barra de botões (Lume, Ideias/Pesquisa, Livro de Contas, Diplomacia, Ranking, Enciclopédia) logo abaixo do cartão.
- Avisos como **balões** à direita do cartão; clique → **modal de decisão** central (também para `pendingEvent`).
- **Painel de unidades** no canto superior direito (onde estavam Lume/Ideias): lista rolável de exércitos/unidades, arrastar para grupos com ícone e cor (salvo no save de UI), barra de desgaste, clique seleciona e voa.

### Janelas (`ui-windows`, dono de `src/ui/hud/economy/*`, `crown/RealmSection.*`, `crown/WarSheets.*`, novos `src/ui/hud/diplo/*`, `src/ui/hud/research/*`)
- **Janela única de cidade** (substitui CityCard + seção da cidade): informações, lotes, camadas, celeiro, construir unidades (com custo e comida/mês do colono), foco.
- **Cartão diplomático** de um reino (relação, tratados, aliança, guerra, melhorar relações), aberto ao clicar num reino.
- **Árvore de pesquisa** (cartão grande com nós, custo, bônus de difusão).
- **Orçamento por setor** no Livro de Contas (controles deslizantes com efeito explicado).
- Ações de exército: separar, juntar, dissolver unidade, colonizar; aviso de fronteira fechada.

### Mapa (`render`, dono de `src/game/render/armies/*` (menos flags.ts), `render/political/labels.ts`, `render/economy/*`)
- Barra de desgaste pequena acima de toda unidade/exército, ícone do motivo quando em desgaste, bandeira ao lado, ícone terra/mar sobre o colono.
- **Placas de cidade**: nome, bandeira, população; fundo vermelho (em guerra com o jogador), azul (aliado).
- Nome do recurso ao passar o mouse num depósito.

## Passada B (2026-12-02)

### Marinha — núcleo (`navy-core`, dono de `src/game/sim/war/naval.ts` (novo), trechos navais de `war/engine.ts`, `war/units.ts`, `war/index.ts`)
- Tipos `domain: "sea"`: `barcoRemo`, `barcaCarga`, `gale`, `galeGrande`, `nauVela` (custos em Riqueza, madeira, mão de obra; casco, combate, transporte em homens, estoque em unidades de bem, desgaste costa/alto mar). Construídos em cidade com porto (costeira, ou de rio com saída para o mar só o Barco a Remo); Galé, Galé Grande e Nau exigem **Estaleiro** (`econ.hasBuilding(settlement, "estaleiro")`).
- Navios formam **frotas** (como hostes): mover pelo mar (rota de `navy-path`), juntar, separar, dissolver navio.
- **Desgaste:** costa (≤ 80 km) lento, alto mar rápido (Nau menos). **Reparo do casco só no verde**, perto de cidade própria, aliada ou com `portShare`. **Vermelho afunda navios de vez.** Manutenção em madeira (e Riqueza) paga sempre pelo dono (`econ.chargeGoods(polity, goods)` + `bookExternal(polity, "manutencao", …)`), × orçamento naval.
- **Embarcar/desembarcar:** hoste de terra a ≤ 30 km de uma frota própria na costa pode embarcar (ordem `embark {armyId, fleetId}`, resposta com quantos sobem e quantos ficam); colono e explorador embarcam; `disembark {fleetId, toLon, toLat}` na costa.
- **Estoque da frota:** `fleetStock {fleetId, good, amount}` (carregar do celeiro da cidade do porto onde está atracada, ou descarregar). Hostes de terra a ≤ 40 km de uma frota própria/aliada se abastecem dela como de uma cidade (consomem o estoque). Snapshot `fleets[]` com navios, casco, desgaste, estoque, nível de suprimento (`supplyTier`).
- Batalha naval simples (Lanchester com casco/combate) quando frotas inimigas se encontram; transporte afundado perde a carga.

### Marinha — rotas e zona marítima (`navy-path`, dono de `src/game/sim/war/path.ts` e novo `war/seaPath.ts`)
- Grade marítima: costa (≤ 80 km) × alto mar; rotas de frota por mar (A* com custo maior em alto mar), saídas de rio navegáveis para Barco a Remo.
- **Zona marítima** de cada reino (mar a ≤ ~60 km da costa dele): navios não entram sem guerra, `openBorders`, aliança ou `portShare`; rota rejeitada com `closedSea`.
- `isCoastalSite(lon, lat)` / `hasSeaAccess(settlement)` para o porto e para o ícone do colono.

### Marinha — IA logística (`navy-ai`, dono de `src/game/sim/ai/*`)
- A IA costeira constrói barcos/galés pelo orçamento naval, carrega estoque antes de expedições, embarca hostes para atacar além-mar e colonos para ilhas/costas, volta para reparar e reabastecer. Também usa `portShare`.

### Economia naval (`econ-navy`, dono de `src/game/sim/economy/*`)
- Construção **Estaleiro** (lote de Instituição em cidade costeira), API `hasBuilding`, cobrança de bens para manutenção naval e construção de navios, transferência celeiro ⇄ estoque da frota.

### Desempenho e ritmo (`perf2`, dono de `src/game/sim/crown/*` (menos o necessário de `portShare` em `relations.ts`), `src/game/sim/ideas/*`)
- Meta: total ≤ 0,42 ms/dia. Espalhar relações e ranking por reino ao longo dos meses, dividir as fases de `crown/realm.ts`, difusão anual das Ideias amortizada. Eventos de decisão do jogador mais espaçados (no máximo ~1 a cada 4–6 anos, nunca nos primeiros 5 anos). Efeito de `portShare` (reparo/abastecimento) via helper `canUsePort(a, b)`.

### Criar civilização (`create-civ`, dono de `src/ui/TitleScreen.*`, `src/ui/hud/FollowOnboarding.*`, novo `src/ui/hud/create/*`, `crown/Ceremony.*`, e pequenos ganchos na sociedade/coroa)
- Na tela inicial: **Criar civilização** — editor de bandeira (gerador da Passada A: divisões, cores, símbolos com busca, brasão, "sortear"), cor do reino, nome do reino, nome da Casa, nome da cultura/língua, lugar de início escolhido no mapa ou sorteado. Ordem/opção de início `customCiv` aplicada ao bando escolhido (determinística, salva no save).

### Interface naval (`ui-navy`, dono de `src/ui/hud/shell/UnitPanel.*`, `src/ui/hud/economy/CityCard.*` e `Windows.*`, novo `src/ui/hud/navy/*`, `crown/ArmyBar.*`)
- Construir navios na janela da cidade (exigências: porto, Estaleiro, Ideia); cartão da frota com navios, casco, desgaste e **estoque** (carregar/descarregar bens); botão **Embarcar** na hoste com "sobem X · ficam Y"; Desembarcar; frotas no painel de unidades e nos grupos; aviso de mar fechado.

### Mapa naval (`render-navy`, dono de `src/game/render/armies/*`, `render/water/*` se preciso)
- Miniaturas de navio bonitas sobre a água (remos/vela animados, esteira), bandeira, barra de desgaste, **ícone pequeno de suprimento** (vermelho crítico), rota marítima, cursor com aviso de "mar fechado".

### Enciclopédia (`codex`, dono de `src/ui/hud/codex/*`)
- Verbetes de cada navio, frota, Estaleiro, desgaste no mar, reparo, estoque da frota, embarque, zona marítima, portos compartilhados, criar civilização; passos novos no Tutorial.

## Integrador
Depois dos donos: `npx tsc --noEmit`, `npx eslint src`, selftests da economia e das Ideias, `npm run sim -- --seed A7F3 --years 1000 --crown bot --verify` (+ `--save-at 3800 --resume`), correção do que quebrou, PENDENCIAS atualizado.
