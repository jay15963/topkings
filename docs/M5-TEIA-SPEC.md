# M5 — Teia de Comércio: spec técnica

Fonte do design: **GDD §6d** (autoritativa). Esta spec fixa estruturas, fórmulas, contratos e donos para três construtores paralelos: **SIM-WEB**, **SIM-ROUTES** e **UI**. O esqueleto compartilhado já existe e compila (`npx tsc --noEmit -p .` limpo): leia-o antes de começar.

## Regras para todos
- Código/comentários em inglês; textos do jogo em pt-BR; só nomes canônicos (GDD §8). Sem `Math.random`/`Date.now` na simulação; laços sempre em ordem de id.
- Sem `git`, sem `next build`, sem servidor de desenvolvimento, sem navegador. Permitidos: `npx tsc --noEmit -p .`, `npx eslint <arquivos>`, os selftests e `npm run sim`.
- Saves antigos continuam carregando: o codec da economia **fica v6**; estado novo só em **caudas** (§10). Campos novos de JSON (tratados) são opcionais com padrão.
- Não use o código morto do M4: `trade.ts`, `treaties.ts`, `createMarket`/`createMarketLayer`/`createTrade` (só o `selftest-market` usa). O mercado vivo é `createFeiraNet` em `market.ts` + tratados em `index.ts`.
- Não escreva `st.feira[slot]` (pops.ts usa para migração). A pertença cidade→feira mora na teia (`net.nodeOfSettlement`).
- Desempenho (§14): nada de alocação por dia; caminhos só quando a teia muda.
- Arquivo compartilhado = de um dono só (§15). Os outros só chamam a API dele. Releia o arquivo antes de editar.

## 0. Como é hoje (base)
- `createFeiraNet` (market.ts): feiras = **grupos de reinos** em torno do maior reino (capitais a ≤ 850 km). O estoque de um reino é o celeiro da capital (reinos de detalhe, tier ≥ 1) ou o livro agregado (`baseHook`, tier 0). Rotas = 5 vizinhas mais próximas a ≤ 1500 km. Cada rota, 1×/ciclo no seu slot, faz até 3 escolhas de bem por direção. A guerra fecha a rota. A tarifa vai para `imp.comCur`.
- Só a capital troca. As obras pegam bens só do celeiro da própria cidade. Os tratados (index.ts `treatyMonth`) saem do celeiro da capital (ou do acampamento do bando).
- Em 400 anos (seed A7F3): 390 reinos (a maioria bandos), 85 feiras, 110 rotas, LOD 385/4/1. Economia 0,137 ms/dia (já acima do limite de 0,08; **não piore**).

## 1. Esqueleto já criado (não recriar)
| Arquivo | O que tem |
|---|---|
| `economy/freight.ts` | `freightPerUnit`, `freightCost`, `nationalFreight`, `effectiveKm`, `planSourcing`, `freightSelfCheck` e as constantes (§3). Puro: o worker e a UI importam. |
| `economy/selftest-freight.ts` | `node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-freight.ts` (passa). |
| `economy/saveTail.ts` | `TEIA_TAIL_MAGIC`, `ROTA_TAIL_MAGIC`, `readerRemaining(r)`. |
| `economy/crownRoutes.ts` | `createCrownRoutes(host)` com API em stub, `CrownRoute`, `CrownRouteHost`, `MAX_CROWN_ROUTES=12`, `ROUTE_KEEP_MONTHS=1`, `AI_MAX_ROUTES=4`. |
| `economy/types.ts` | Ordens `createCrownRoute`/`editCrownRoute`/`cancelCrownRoute` (+ `ECON_ORDER_KINDS`), `buildInLot.national?`, `TreatyTerms.exportFeira?/importFeira?`, `TreatyView` (+ feira names / freight), `FeiraView` (+ centralidade, todos opcionais), `CrownRouteReason`, `CrownRouteView`, `TeiaNodeView`, `TeiaEdgeView`, `TeiaView`, `CityEconView.feiraNode?/feiraName?`, `BudgetView.expense.fretes?`, `EconSnapshot.teia?/crownRoutes?`, eventos `crownRoute` e `feiraHub`. |
| `economy/market.ts` | `FeiraNetHost` com ganchos opcionais da Teia; **stubs** no objeto `net` (§2.5) com corpo provisório; cauda TEIA (magic + versão 0) no save/load. |
| `economy/index.ts` | Ganchos da Teia no host da rede (`tierOf`, `isBand`, `forEachTown`, `slotOf`, `slotStoreRef`, `slotProduced/Used`, `slotHasPort`, `grid`, `ideasMask`, `bookToll`→`comCur`, `bookTransitTax`→`goodsCur`), `routes = createCrownRoutes(...)`, ordens de rota roteadas, `routes.daily(day)` antes de `net.daily(day)`, checksum, cauda ROTA (rotas + `freteCur` por reino), snapshot com `teia: net.teiaView(viewer)`, `crownRoutes` e a lista de feiras do jogador a partir de `net.feirasOfRealm`. |

## 2. Nós da Teia (SIM-WEB, market.ts + web.ts)

### 2.1 Tipos de nó
- **Feira própria de um povo distante (`seat:"regiao"`, 2026-12-03)**: todo reino tier 0 não-bando com capital **Vila+** (`FEIRA_MIN_STAGE` 2, `host.capitalStage`) é dono de um nó na sua capital (estoque agregado do baseline, como antes); site kind 1 (sem os +300 km de grupo). Reinos tier 0 com capital Aldeia/Acampamento entram no nó mais próximo a ≤ NET_HUB_KM (850), senão ficam fora; bandos ficam sempre fora. Nós numerados pelo id da cidade-sede (estáveis entre reconstruções). A cada 6 ciclos, um povo que deveria ter feira e não tem marca a teia para reconstruir no próximo slot 0. Custo: abertura/fecho de ligação invalida só as linhas de caminho que alcançam uma das pontas; a reconstrução renumera e mantém as linhas cuja busca não tocou nó alterado (`carryRows`); nó pequeno (1 povo < 20 mil) conhece 5 destinos e faz 2 escolhas por ciclo; `buildEdges` filtra pares por faixa de latitude/longitude antes da distância exata. *Regra antiga, substituída:* reinos tier 0 agrupados (NET_HUB_KM 850, maior população primeiro), com duas mudanças: (a) **um bando nunca é dono/sede** (o dono é o maior reino assentado do grupo); (b) um grupo só de bandos **não vira feira** (os bandos ficam fora do comércio espontâneo e seguem com os tratados do acampamento, GDD §6d). Reinos tier ≥ 1 **nunca** entram em grupo.
- **Feiras próprias (`"capital"` / `"sede"`)** para cada reino tier ≥ 1 que não é bando: a capital é sempre sede. Outras cidades do reino viram sede, por ordem de pop desc e sid asc, se (a) estágio ≥ 1 e a mais de `SEAT_KM = 250` km de todas as sedes já escolhidas do reino, **ou** (b) têm Mercado concluído (nível ≥ 1) e estão a mais de `MERCADO_SEAT_KM = 100` km. Máximo `MAX_SEATS = 6` por reino. Cada cidade do reino entra na sede mais próxima (km). O nome é `Feira de <cidade-sede>`.
- O **dono** de um nó (`hubP[f]`, `ownerOf(f)`) recebe os pedágios. `r.feira` de um reino tier ≥ 1 = a feira da sua capital (o resto do index.ts continua lendo `r.feira`).
- A regra (b) e os 250 km são escolhas técnicas desta spec. A UI registra uma linha no GDD §6d (§13).

### 2.2 Estoque, oferta e preço por nó
- Grupo: igual a hoje (estoques dos membros via `storeRef`, envio espalhado por população).
- Sede/capital: o estoque é o **celeiro da cidade-sede** (`host.slotStoreRef(seatSlot)`). Oferta = Σ `slotProduced` dos membros + importações; demanda = Σ `slotUsed` + exportações. O preço segue a mesma fórmula de `feiraMonth`. **Só a feira da capital** escreve `r.price` (as cidades continuam usando o preço do reino). Os preços das outras sedes só guiam o comércio.
- Uso mensal do nó (para KEEP e variedade): grupo = Σ `r.cons` dos membros; sede = Σ `slotUsed` dos membros.

### 2.3 Reconstrução (`rebuild`, só em dia de slot 0 com `dirty`)
- `dirty` liga com `yearly()` (já existe), `realmsChanged()`, `markDirty()`. **SIM-ROUTES** chama `net.markDirty()` em index.ts quando uma cidade de reino tier ≥ 1 é fundada, transferida ou removida, quando o LOD reclassifica os reinos (yearly) e quando termina um Porto ou um Mercado (evento `buildingDone`).
- Guarde a pertença como **lista de sids** por nó (salva). `nodeOfSid` é derivado (Map/Int32Array, não salvo, refeito no load/rebuild). Cidade nova entre rebuilds → 0 → feira da capital.
- Preço de nó novo: média ponderada como hoje. Nó que sobrevive (mesma sede) mantém o preço.

### 2.4 Arestas
- **Massas de terra**: rótulos 8-conexos de `grid.land ≥ 128`, uma BFS na primeira reconstrução (Int32Array de fila), derivados, não salvos.
- Rios: copie `labelRivers`/`riverOf` de `createMarket` para web.ts (RIVER_MIN 4).
- Candidatos para cada nó f (pule pares com |Δlat|×110,57 > 2500 km):
  - **terra** (modo 0): mesma massa de terra e km ≤ 900;
  - **rio** (modo 1): mesma massa, mesmo rótulo de rio nas duas sedes e km ≤ 1200;
  - **mar** (modo 2): as duas sedes "porto" (célula da sede com `coastKm ≤ 15` **e** um membro com `slotHasPort`; em grupo basta a célula da capital-dono costeira) e km ≤ 2500; acima de 600 km exige a Ideia **Vela** de um dos donos.
  - Se mais de um modo vale, fica o de menor `effectiveKm` (freight.ts `MODE_FREIGHT_MUL` = terra 1, rio 0,7, mar 0,6).
- Por nó, os `MAX_EDGES_PER_NODE = 6` menores em km efetivo; união dos dois lados; ordem estável (a<b, depois b). Toda sede se liga à sede própria mais próxima se ainda não tiver ligação própria e km ≤ 1500 (estrada real).
- Estado por aresta (SoA): `eA, eB, eKm, eEkm, eMode, eCap, eOpen(u8), eUsed` (capacidade gasta neste mês), `eVolCur, eVolLast`.
- **Capacidade** (unidades/mês), recalculada no slot 0: `eCap = EDGE_CAP_BASE[mode] + 0.5 × min(merchCap(a), merchCap(b))`, com `EDGE_CAP_BASE = [40, 70, 90]`. `eUsed` zera no slot 0.
- **Aberta** (checada no slot 0 e em toda reconstrução): fechada se os donos de a e b estão em guerra, ou se `host.besieged?.(seat)` está ativo em uma das sedes (opcional; SIM-ROUTES liga se for barato). Fechou → evento `routeClosed` como hoje. Mudou algum `eOpen` → `pathEpoch++` e `teiaVer++`.

### 2.5 Contrato do `net` (stubs já no código; SIM-WEB troca os corpos, assinaturas fixas)
`webVersion()`, `feirasOfRealm(p,out)` (feiras próprias, a da capital primeiro), `feiraOfPolity(p)` (onde o reino troca, inclui grupo), `nodeBySeat(sid)`, `nodeOfSettlement(sid)`, `seatOf(f)`, `ownerOf(f)`, `nameOf/lonOf/latOf(f)`, `pathKm(a,b)` (km **efetivo** do caminho mais barato; 0 se a===b; −1 sem caminho), `pathNodes(a,b,out)` (origem primeiro; [] sem caminho), `nodeSurplus(f,p,g,keepMonths)`, `nodeTake(f,p,g,qty)`, `nodeGive(f,p,g,qty)` (soma em `impCur` do nó), `noteRouteFlow(a,b,qty)` (soma volume e capacidade usada nas arestas do caminho e em `throughput` dos nós do meio; Rotas da Coroa não pagam pedágio), `teiaView(viewer, force?)`. Os já existentes (`view`, `neighbours`, `flows`, `lastMonth`, `daily`, `yearly`, `save/load`, `checksum`) continuam. `view(f)` passa a preencher os campos opcionais de `FeiraView` (§8).

### 2.6 Cache de caminhos
- Por nó de origem S: `dist` (custo de busca), `ekm` (km efetivo acumulado = frete), `prev`, `hops`, carimbo `epoch`. Calculado **sob demanda** (fluxo da origem, `pathKm`, view) e válido até `pathEpoch` mudar (reconstrução ou mudança de `eOpen`). Matriz N×N de Float32/Int16 enquanto N ≤ 400. Acima disso, cache só das origens usadas.
- Dijkstra com heap binário pré-alocado, só arestas abertas, `MAX_HOPS = 6`, corte de custo `MAX_PATH_COST = 4500`. Peso da aresta = `eEkm` + `HOP_KM = 60` por nó intermediário + `TOLL_KM = 80` se o dono do intermediário não é o dono de S. **Não se expande** através de nó cujo dono está em guerra com o dono de S. Na escolha de destino D, descarte o caminho se algum intermediário estiver em guerra com o dono de D.
- `pathKm` devolve o `ekm` do caminho (sem os pesos de salto ou pedágio). O cálculo é determinístico e o cache é derivado (não salvo; o resume recalcula igual).

## 3. Frete único (freight.ts, pronto)
- `perUnit(ekm) = 0.04 × (ekm/100) × (1 + ekm/600)` moedas/unidade. Exemplos: 100 km 0,05; 300 km 0,18; 1000 km 1,07; 2000 km 3,47; 4000 km 12,3. É superlinear: perto é barato e longe fica caro muito mais rápido que a distância.
- `freightCost(qty, ekm) = qty × perUnit`. Vale para **Rotas da Coroa** e **tratados**.
- `nationalFreight(qty, ekm) = max(5, 4 × qty × perUnit)` por linha de bem, para as **obras com estoque nacional**.
- A distância é sempre `net.pathKm(a,b)` (km efetivo pela teia). Tratado sem caminho (acampamento de bando, teia cortada): km em linha reta × `STRAIGHT_KM_MUL = 1.5`. Rota da Coroa ou obra sem caminho: recusa (`unreachable`).
- O comércio espontâneo **não** usa este frete. Ele usa o atrito de hoje (§4).

## 4. Comércio espontâneo em vários saltos (SIM-WEB)
Por ciclo, cada nó S roda no seu slot (mesmo calendário de `feiraMonth` de hoje), substituindo o `routeMonth` por rota:
1. `feiraMonth(S)` (preço, oferta e demanda) e então **variedade** e **capacidade dos mercadores**:
   - `V(S)` = nº de bens com estoque do nó ≥ `max(3, 0.5 × uso mensal)`;
   - `varietyMul = min(2.2, 1 + 0.07 × max(0, V − 6))`;
   - `merchCap(S) = (20 + pop × 0.004) × varietyMul` (pop = Σ membros). Ajuste as constantes base para que, sem variedade, o volume mundial fique a ±30 % do de hoje (verifique na linha "M4 market" do harness).
2. Destinos: os `MAX_DEST = 10` nós alcançáveis mais baratos (via cache).
3. Atrito por destino: `fr = 0.1 + ekm/3000 + TOLL_PCT × nForeign + tarifa(D)`, onde `TOLL_PCT = 0.03`, `nForeign` = intermediários cujo dono não é o de S nem o de D, e a tarifa é `imp.tariff/100` quando os donos de S e D diferem. `gap(D,g) = (P_D − P_S(1+fr)) / P_S`.
4. Até `NET_PICKS = 4` escolhas, cada uma o maior gap sobre D×G (≤ 300 comparações). `q = capLeft × min(1, gap/0.6) × 0.35`, limitado pela sobra de S (KEEP 2 meses, como hoje) e pela **folga do gargalo** do caminho (`min(eCap − eUsed)`).
   - **Congestionamento:** se a folga < 50 % de q, faça **uma vez por ciclo de S** uma Dijkstra temporária com peso × `(1 + 4·eUsed/eCap)`. Se achar outro caminho para D com folga, use-o. Esse caminho não entra no cache.
5. Envio: tira de S (como `ship()` hoje) e entrega em D (sede: o celeiro da sede; grupo: espalhado por pop). Para cada intermediário X: `throughputCur[X] += q`; se o dono de X ≠ dono de S e de D, `host.bookToll(dono X, q × P_S[g] × TOLL_PCT)` e `tollCur[X] += …`. Para todo X: `host.bookTransitTax(dono X, g, q × P_S[g])` (index cobra `max(0, taxa do bem) × 0.5`) e soma em `tollCur[X]` o que foi cobrado (o index não devolve o valor: calcule a parte do pedágio e estime a taxa com a mesma regra, ou exponha `taxRate(p,g)` no host). Em cada aresta: `eUsed += q`, `eVolCur += q`. Em S: `originCur += q`; em D: `destCur += q`. `impCur/expCur` e a tarifa como hoje.
6. `rFlows`/`flows()` para o mapa normal: devolva os fluxos origem → destino (não as arestas), forte primeiro, ≤ 200, `kind` pelo modo da 1ª aresta (tratados à parte, como hoje).

**Fechamento do mês (slot 29):** cur→last para throughput/origin/dest/toll e `eVolCur→eVolLast`; `teiaVer++`. **Centros:** `score = throughputLast + 0.5 × (originLast + destLast)`. Os 3 maiores com `throughputLast ≥ 30` → `hubTier 2` (centro mundial). Os seguintes até 12 % dos nós (arredondado para cima) com `throughputLast ≥ 8` → `hubTier 1` (centro regional). Quando `hubTier` passa de `hubMax[f]` (salvo), dispara o evento `feiraHub` e atualiza `hubMax`.

`lastMonth()` ganha: `nodes, edges, closed, multiHop` (fluxos com ≥ 1 intermediário), `transit` (unidades), `tolls` (moedas), `hubs`. SIM-WEB imprime isso na linha "M4 market" de `scripts/sim/run.ts`, junto com `rotas da Coroa N` (`e.crownRouteCount?.()`) e `IA obras recusadas` (`e.stats.aiBuildRefused ?? 0`).

## 5. Rotas da Coroa (SIM-ROUTES, crownRoutes.ts)
- Registro `CrownRoute` (já definido): `fromFeira`/`toFeira` são **sids das sedes** (estáveis entre reconstruções). `status: CrownRouteReason`.
- Ordens:
  - `createCrownRoute`: bem válido; `0.1 ≤ qty ≤ 10000`; as duas feiras próprias (`host.feiraBySeat(p, sid) > 0`) e diferentes. Senão → `"invalid"`. Mais de 12 rotas → `"limit"`. Sem caminho → `"unreachable"`.
  - `editCrownRoute`: qty > 0 e/ou `paused`. Rota de outro → `"notYours"`.
  - `cancelCrownRoute`: remove a rota.
- **Execução** (`daily`, rota no slot `id % 30`, antes de `net.daily`):
  1. Resolve a/b pelas sedes. Faltou uma → `gone`.
  2. `pathNodes(a,b)` vazio → `noPath` (a guerra no caminho já é excluída pela busca e vira `noPath`; se a/b é de dono em guerra → `war`).
  3. `sur = nodeSurplus(a, p, g, ROUTE_KEEP_MONTHS)`; `move = min(qty, sur)`.
  4. `fr = freightCost(move, pathKm)`. Se o Tesouro < fr, `move = Tesouro / perUnit`.
  5. `move < 0.05` → `noSurplus` ou `noWealth`.
  6. Senão `nodeTake(a)`, `nodeGive(b)`, `noteRouteFlow(a,b,move)`, `host.payFreight(p, fr)`, `lastMoved/lastFreight` e `status ok`.
  - Mudou entre ok e não-ok → evento `crownRoute` (`paused` / `resumed`, com o motivo).
- O frete é contado no reino em `freteCur` (já ligado no host). Em `realmMonth`, SIM-ROUTES o lança em `b.expense.fretes` (÷ `lodMonths` como as outras linhas) e zera. O Tesouro já foi debitado: a linha `outras` não pode contar isso de novo.
- `views(viewer)`: só as rotas do próprio reino, com nomes, coordenadas, `path` (ids de feira) e `km`.
- `compact(alive)` no yearly do index (junto da compactação dos tratados).

## 6. Tratados entre feiras (SIM-ROUTES, index.ts)
- `TreatyTerms.exportFeira/importFeira` são sids de sede por **papel**, salvos no JSON. Resolução: `resolveFeira(p, sid)` = `nodeBySeat(sid)` se p é dono ou membro daquele nó; senão a feira da capital (`feirasOfRealm(p)[0]`, ou `feiraOfPolity(p)` para grupo). Bando = acampamento (0). Tratados antigos = feira da capital.
- `proposeTreaty`: valida as feiras quando vierem (feira que não é do reino → `"invalid"`) e grava as resolvidas.
- `treatyMonth`:
  - envio: `nodeTake(fe, exp, g, q)` → `nodeGive(fi, imp, g, q)` (bandos: `storeAvail`/`storeMove` como hoje);
  - frete: `freightCost(shipped, km)` com `km = pathKm(fe, fi)`, ou linha reta × 1,5 se não houver caminho;
  - quem paga o frete é **quem importa**, no `freteCur`. Se o importador for bando, paga o exportador;
  - o importador paga preço + frete; se não pode pagar tudo, recebe menos (mesma regra de pagamento parcial de hoje);
  - guarde `freightLast` no registro (JSON).
- `aiAccepts` do lado importador: compare `price + freightPerUnit(km)` com os mesmos limites de hoje. O exportador não muda.
- `TreatyView` ganha `exportFeiraName`, `importFeiraName`, `freightKm`, `freightLast` e `freightPerMonth` (na qtd cheia).
- Proposta da IA (ai/economy.ts): `importFeira` = a sua feira com a maior falta do bem; `exportFeira` = a feira do parceiro com a maior `nodeSurplus`.

## 7. Obras com estoque nacional (SIM-ROUTES, construction.ts / production.ts / index.ts)
- Só obras **da coroa** (dono 0: jogador e IA). As obras orgânicas continuam só com o celeiro próprio.
- `applyLotOrder` repassa `o.national === true` (por exemplo `ctx.national`, ligado e desligado em volta da chamada).
- `startBuild` (coroa):
  - `plan = planSourcing(target, cost.goods, towns, webKm, national)`, com `towns` = cidades vivas do mesmo reino (`SourcingTown`: sid, feira = `net.nodeOfSettlement(sid) || capital`, estoque = `st.stock` do slot) e `webKm = net.pathKm`;
  - dinheiro = riqueza + valor dos bens + `plan.freightTotal`. Verifique o Tesouro antes de mover qualquer coisa;
  - `!plan.ok` → `"noGoods"`;
  - aplique `plan.draws`: tira dos doadores e registra `consumedCur` e `realm.demCur` como `market.take` faz hoje;
  - pague tudo em `fiscal.pay(p, "obras", money)`.
- O host do core recebe o necessário por `createCoreParts(opts)`: uma função `sourcing` que devolve as cidades do reino e `webKm`. Isso só roda em ordens da coroa (raras), então montar a lista na hora é aceitável.
- Prévia na UI: a mesma `planSourcing` com `CityEconView.stock` + `feiraNode` e `webKm` tirado de `teia.ownKm` (§8). É aproximada (cidades a cada 10 dias), por isso a UI mostra "≈".
- Recusa com a caixa desmarcada: a sim devolve `noGoods`. A UI escreve o motivo a partir do seu plano: `lines[].missing`, `nationalAvail` e `freightIfNational`.

## 8. Snapshot e views (dono do campo indicado)
- `EconSnapshot.feiras` (index, já ligado): as feiras próprias primeiro (capital na frente), depois as ligadas a elas.
- `FeiraView` extra (SIM-WEB, em `net.view`): `seat`, `memberPolities`, `stock` e `surplus` (estoque − KEEP 2 meses), `throughput`, `originVol`, `destVol`, `tollIncome` (último mês fechado), `links` (vizinhas por aresta aberta), `hubTier`, `variety`, `merchantCap`.
- `EconSnapshot.teia` (SIM-WEB, `net.teiaView(viewer)`):
  - devolve `null` se `teiaVer` e `viewer` não mudaram desde o último envio (guarde `sentVer`/`sentViewer`, não salvos);
  - `nodes` (todos), `edges` (todas), `ownIds` (feiras do viewer) e `ownKm` (linhas `pathKm(own → cada nó)`, −1 sem caminho);
  - é montado no snapshot e pode preencher o cache de caminhos (derivado, não muda a sim).
- `EconSnapshot.crownRoutes` (SIM-ROUTES, já ligado em `routes.views`).
- `CityEconView.feiraNode/feiraName` (SIM-ROUTES, index.ts).
- `TreatyView` extras (SIM-ROUTES).
- A UI e o render guardam o último `teia` não-nulo (como `deposits`/`map`).

## 9. Eventos → Crônica (SIM-ROUTES, wire.ts)
- `crownRoute` (só do jogador): `paused` → tipo `"routeClosed"`, título "Rota da Coroa parada", texto com o bem, as feiras e o motivo em pt-BR. `resumed` → `"tradeTreaty"`, "Rota da Coroa retomada".
- `feiraHub` (só do jogador): `"tradeTreaty"`, título "Feira de X vira centro regional/mundial".
- Não crie tipos novos de `ChronicleEvent`.

## 10. Save (sem subir a versão do codec)
- Ordem do blob da economia: `…legado… net.save legado` → **cauda TEIA** (market.ts: `i32 TEIA_TAIL_MAGIC`, `u8 versão`, dados da teia) → **cauda ROTA** (index.ts: `i32 ROTA_TAIL_MAGIC`, `u8 versão`, `routes.save`, `i32 nReinos`, `f64 freteCur` por reino em `realmList`).
- Código novo **sempre** escreve as duas caudas. No load, `readerRemaining(r) > 0` ⇒ as duas estão lá (confira a magic). Save antigo ⇒ `dirty = true` (rede refeita no próximo slot 0), sem rotas e com `freteCur` zerado (já implementado).
- **SIM-WEB** suba a versão da cauda TEIA para 1 e grave, depois do legado:
  - nós: `seat` (u8), `storeSlot`, `memberSids` (início + lista), `throughput/origin/dest/toll` cur e last, `hubTier`, `hubMax`, `variety`, `merchCap`;
  - arestas: todos os arrays de §2.4.
  - Os campos legados mantêm ordem e significado (os do grupo são os de hoje). Sem cauda → `dirty`.
- A cauda ROTA (versão 0) é JSON da lista de rotas. Ao mudar o layout, suba o byte e leia as duas versões.
- Checksums: SIM-WEB soma o volume das arestas, `eOpen` e o throughput dos nós (arredondados) em `net.checksum`; SIM-ROUTES soma as rotas (stub já soma id e `lastMoved`).

## 11. Modo de mapa "Teia" (UI)
- `sim/types.ts`: `"teia"` em `MapMode`, `MAP_MODES` (depois de `feiras`) e `MAP_MODE_LABEL` ("Teia"). Também em `render/political/index.ts` `MODE_INDEX` (`teia: 0`) e em `MapModeToggle.tsx` (HINT "feiras, pedágios e Rotas da Coroa" e ícone de nós ligados).
- Novo `src/game/render/economy/teia.ts` (`TeiaLayer`), criado e atualizado pelo `EconomyLayer` (render/economy/index.ts), visível **só** no modo `teia`, com entrada e saída suaves (ease como `kRibbon`):
  - **Arestas:** reuse `RIBBON_VERT/RIBBON_FRAG` numa `InstancedBufferGeometry` própria (mesmo esquema `iP/iQ/iR` de `buildRibbons`, 3 cópias em WRAPS). Cor por modo: terra ocre, rio azul, mar branco. Fechada: tracejado vermelho (`blocked`). Largura em px fixos `1.5 + 6·sqrt(volume/maxVolume)`, nunca em escala de mundo. Fluxo animado (o shader já deriva).
  - **Rotas da Coroa** (`crownRoutes[].path`): segmentos pela sequência de nós, com um novo `kind` 4 em `shaders.ts` (lápis-lazúli real com fio de ouro). Parada = esmaecida.
  - **Feiras:** medalhão por nó (instanciado, px fixos). Centro mundial: anel de ouro pulsando. Regional: anel de prata. Comum: ponto discreto. Nomes dos centros e das feiras próprias com `FeiraLabels`.
  - **Caravanas/barcos/navios** (`buildMovers`) correndo pelas arestas com volume.
  - Wash da economia desligado nesse modo. Névoa: só nós de reinos conhecidos (ou próprios) e arestas com as duas pontas visíveis.
  - Clique num medalhão abre a janela da Feira (mapClick).
  - Som: `rustle` ao entrar no modo (já existe no toggle).
- Nada da teia aparece no mapa normal (Reinos etc.). As fitas de fluxo atuais seguem em Feiras/Recursos como hoje.

## 12. IA (SIM-ROUTES, ai/economy.ts + index.ts)
- **Obras fora da capital:** para tier ≥ 1, além da lógica atual da capital, 1×/mês escolha uma cidade não-capital em rodízio `towns[(month + p) % n]` (slots em ordem). Mesma lista de prioridades (básicos primeiro, por `wantsBasics` adaptado para receber o slot), com o portão de Tesouro > 6 × manutenção e **no máximo 3 `applyOrder` por reino por mês**. A IA não usa estoque nacional (a mesma feira vem de graça).
- **Não desperdiçar ordens:** exponha `econ.canRaise(slot, lot)` (index → coreHook, com `lotBuild ≤ 0 && level < maxLevelAt`) e só tente subir nível quando for verdade. Em obra nova, confira lote livre e terra/jazida antes. Conte as recusas em `stats.aiBuildRefused`. Meta: −80 % de recusas na linha do harness.
- **Rotas da IA** (`routes.aiPlan(p, day)` no tick da IA): reinos tier ≥ 1 com ≥ 2 feiras próprias, a cada 6 meses (`month % 6 === p % 6`). Bens `[grao, madeira, pedra, ferramentas, sal, armas, tecidos]`. Destino = feira própria com estoque < 1 mês de uso. Origem = feira própria com `nodeSurplus ≥ 2 × uso do destino`. `qty = min(sur/4, uso)` arredondado a 0,1, desde que `freightPerUnit(km) ≤ 0.6 × preço`. Até 4 rotas; cancela as que ficam 3 execuções seguidas fora de `ok`. Ordem com `source "ai"`.
- **Tratados da IA:** feiras como em §6.

## 13. Enciclopédia, Tutorial, dicas e GDD (UI)
- `codex/entries.ts`, verbetes novos: **teia-de-comercio** (o que é, terra/rio/mar, Vela, guerra e cerco fecham, modo Teia), **pedagio** (3 % por feira estrangeira de passagem + parte do imposto sobre bens), **centros-comerciais** (regional/mundial, como surgem), **variedade** (fórmula em palavras: cada bem além de 6 com estoque soma 7 % aos mercadores, até ×2,2), **rotas-da-coroa** (criar, sobra da origem, frete, motivos de parada), **frete** (fórmula e exemplos 100/300/1000/2000 km), **estoque-nacional** (ordem celeiro → mesma feira → outras feiras com frete ×4, caixa desmarcada por padrão). Atualizar **feiras** (feiras por cidade-sede: 250 km, Mercado) e **tratados-comerciais/tratados** (De → Para, frete pago por quem recebe).
- `tutorial.ts`: um passo "Teia e Rotas da Coroa" depois do passo do Livro de Contas.
- `<Tip>` em todo número novo: frete, pedágio, capacidade, variedade, centro, motivo da rota.
- GDD §6d: acrescentar uma linha "Detalhes (2026-12-03)" com as escolhas técnicas: feiras por sede a 250 km ou com Mercado a 100 km; agrupamento dos reinos distantes; quem paga o frete do tratado; obra pega da mesma feira de graça; constantes de frete e pedágio.

### UI de cada tela (UI)
- **Livro de Contas, aba "Rotas"** (`LedgerTab` + `LEDGER_TABS`):
  - tabela com Bem, Qtd/mês, De → Para, km, Frete/mês, Movido, Estado (motivo pt-BR) e ações (pausar/retomar, editar qtd, cancelar), com animação na entrada e na saída das linhas;
  - formulário **Nova rota**: bem, origem (feiras próprias com a sobra do bem), destino, qtd (sugerida pela sobra) e a prévia `freightCost(qty, ownKm)` com o comentário "barato perto, caro longe";
  - reino com 1 feira: o botão fica desativado e explica como ganhar outra feira (§2.1).
- **Tratados:** coluna **De → Para** (`exportFeiraName → importFeiraName`). Na `ProposeForm`, dois seletores ("Sua feira" e "Feira deles"), preenchidos por um helper puro novo `src/ui/hud/economy/teiaPick.ts`:
  - na importação, a sua feira com maior (demanda − oferta) do bem e a deles com maior `surplus` (ou oferta − demanda);
  - na exportação, o contrário;
  - sem dados da feira do parceiro, a 1ª feira dele em `teia.nodes` (dono ou membro);
  - os dois seletores são editáveis, com a linha "Frete ≈ X moedas/mês, pago por quem recebe" (bando: "o acampamento").
- **CityCard / BuildMenu:**
  - caixa "Usar estoque nacional", desmarcada a cada abertura;
  - cada opção mostra de onde vêm os bens ("celeiro · feira · outras feiras (frete F)") a partir de `planSourcing`;
  - na recusa `noGoods` (ou já antes do clique, chip vermelho): "Faltam X de pedra. No reino há Y em outras feiras; o frete custaria Z moedas. Marque Usar estoque nacional.";
  - o cartão mostra o nome da feira da cidade (`feiraName`).
- **Janela da Feira:** bloco de centralidade, com contadores animados:
  - selo "Centro regional/mundial";
  - passam por aqui X/mês, pedágio Y/mês, origem e destino;
  - ligações (ícone de modo, km, aberta/fechada, volume);
  - variedade N bens e capacidade dos mercadores;
  - botão "Ver na Teia" (muda o modo de mapa e voa até a feira).
- PC primeiro (1280×720–1920×1080). Em celular paisagem nada pode quebrar: tabelas roláveis e seletores nativos.

## 14. Desempenho e verificação
- Antes de mudar (SIM-WEB), meça a base: `npm run sim -- --seed A7F3 --years 400 --crown bot` (linha "econ split": Feira net). Depois, a economia total ms/dia **não pode subir** mais que +0,01 ms/dia sobre a base, e o "Feira net" no máximo 1,25 × a base.
- Por dia: os nós do slot (≈ N/30). Por nó: ≤ 10 destinos × 30 bens × 4 escolhas. ≤ 1 Dijkstra por origem por mudança de `pathEpoch` + ≤ 1 Dijkstra de congestionamento por origem por ciclo. Rotas: O(rotas/30). Tratados: O(1) a mais.
- Zero alocação no caminho diário: heap, escolhas e arrays pré-alocados, crescendo por dobra só na reconstrução.
- Reconstrução: só no slot 0 com `dirty`. BFS de massa de terra: uma vez.
- Selftests novos:
  - SIM-WEB `selftest-teia.ts`: 3 reinos em linha A–B–C, A vende a C passando por B, B recebe pedágio; guerra A–B fecha e desvia por mar; variedade aumenta a capacidade; congestionamento desvia; ida e volta no codec mantém o checksum; save sem cauda → `dirty`.
  - SIM-ROUTES `selftest-routes.ts`: a rota move a sobra, paga frete superlinear, para sem sobra (evento) e volta; limite de 12; obra nacional ok ou recusada com plano; a mesma feira é de graça; tratado antigo sem feira cai na capital e paga frete; ida e volta no codec; save sem cauda ROTA.
- No fim (um só, quem fechar a integração): `npx tsc --noEmit -p .`, eslint dos arquivos tocados, os selftests, `npm run sim -- --seed A7F3 --years 400 --crown bot --verify` (VERIFY e REPLAY OK, balance OK) e `node --import ./scripts/sim/register.mjs scripts/sim/probeResume.ts`.
- A UI não roda navegador nesta fase (o orquestrador verifica depois).

## 15. Donos dos arquivos
| Arquivo | Dono | Os outros |
|---|---|---|
| `src/game/sim/economy/market.ts` (createFeiraNet, `FeiraNetHost`, cauda TEIA) | **SIM-WEB** | chamam a API do `net` (§2.5) |
| `src/game/sim/economy/web.ts` (novo: massa de terra, rios, arestas, Dijkstra/heap, centralidade) | **SIM-WEB** | — |
| `src/game/sim/economy/selftest-teia.ts` (novo) | **SIM-WEB** | — |
| `scripts/sim/run.ts` (linha "M4 market" + estatísticas da Teia/IA) | **SIM-WEB** | SIM-ROUTES expõe `stats.aiBuildRefused`, `crownRouteCount()` |
| `src/game/sim/economy/freight.ts`, `saveTail.ts`, `selftest-freight.ts` | **SIM-ROUTES** (congelados: só correção de bug, avisando os outros) | WEB/UI importam |
| `src/game/sim/economy/crownRoutes.ts` | **SIM-ROUTES** | — |
| `src/game/sim/economy/index.ts` (ordens, tratados, `realmMonth` fretes, cauda ROTA, snapshot, `markDirty`, `canRaise`, cidades `feiraNode`) | **SIM-ROUTES** | SIM-WEB não edita (o host da rede já está ligado; pedidos novos ao host → SIM-ROUTES) |
| `src/game/sim/economy/construction.ts`, `production.ts` (ctx/sourcing) | **SIM-ROUTES** | — |
| `src/game/sim/economy/types.ts` | **SIM-ROUTES** | SIM-WEB/UI pedem acréscimos (só opcionais) |
| `src/game/sim/economy/wire.ts` | **SIM-ROUTES** | — |
| `src/game/sim/ai/economy.ts` | **SIM-ROUTES** | — |
| `src/game/sim/economy/selftest-routes.ts` (novo) | **SIM-ROUTES** | — |
| `src/game/sim/types.ts` (só `MapMode`/`MAP_MODES`/`MAP_MODE_LABEL`) | **UI** | — |
| `src/game/render/economy/*` (index.ts, shaders.ts, labels.ts, novo teia.ts) e `src/game/render/political/index.ts` (`MODE_INDEX`) | **UI** | — |
| `src/ui/hud/MapModeToggle.tsx`, `src/ui/hud/mapClick.ts` | **UI** | — |
| `src/ui/hud/economy/*` (Ledger.tsx, CityCard.tsx, Windows.tsx, econStore.ts, meta.ts, Economy.module.css, novo teiaPick.ts) | **UI** | — |
| `src/ui/hud/codex/*` (entries.ts, tutorial.ts), `src/ui/hud/shell/DiploPanel.tsx` (coluna De → Para, se mostrar tratados) | **UI** | — |
| `docs/GDD.md` (§6d linha de detalhes), `docs/PENDENCIAS.md` | **UI** | — |
| `docs/M5-TEIA-SPEC.md` | arquiteto | correções de contrato só avisando todos |

### Integração entre donos
- **SIM-WEB → SIM-ROUTES:** os corpos do `net` (§2.5) fazem a sim funcionar sem mexer no index. Se SIM-WEB precisar de um gancho novo do host (por exemplo `besieged` ou `taxRate`), deixe-o **opcional** em `FeiraNetHost` e peça a SIM-ROUTES que o ligue no index.
- **UI:** só lê `EconSnapshot` (`teia`, `crownRoutes`, extras de `FeiraView`/`TreatyView`/`CityEconView`) e envia as ordens de types.ts. Tudo é opcional: com os stubs (teia = null, rotas = []), a UI mostra estados vazios bonitos, sem quebrar.
