# M4 "O Mercado" — spec técnica

Fonte: GDD §0 (linha M4), §6, §6b. Contratos de código: `src/game/sim/economy/types.ts` (fonte da verdade dos tipos; esta spec dá os números e as regras). Jogo PC-first desde a M4; mobile continua funcionando.

Regras gerais: nomes originais (nada de termos de outras franquias), texto pt-BR, código em inglês, lore canônica (GDD §8). Sim determinística: RNG com seed (`createRng(mixSeed(seed, …))`), nada de `Math.random`, nada de trigonometria não determinística no estado (usar `world/math.ts`). Todo estado novo tem `checksum()` e `StateCodec` (save/resume reproduz checksums). Edições em arquivos compartilhados (Simulation, worker, protocol, types, crownTypes, HUD raiz) são **aditivas**: releia antes de cada Edit. Escala de unidades/estruturas fixa em km (nunca escala com zoom).

---

## 1. Os 30 bens

O GDD lista 31 nomes; a spec fecha em **30 juntando Ouro e Prata** num só bem ("Ouro e prata"). Unidade abstrata: 1 unidade ≈ o grão que 1000 pessoas comem em ~10 dias. Moeda = Riqueza (1 moeda = 1 Riqueza). `spoil` = perda/mês sem Armazém; `spoilStored` = com Armazém nível 1 (níveis maiores dividem).

| id | key | nome | grupo | preço base | spoil | spoilStored | destinos obrigatórios |
|---:|---|---|---|---:|---:|---:|---|
| 0 | grao | Grão | sustento | 1.0 | 0.06 | 0.01 | cesta, exército, pão, cerveja |
| 1 | peixe | Peixe | sustento | 1.2 | 0.25 | 0.05 | cesta |
| 2 | gado | Gado e carne | sustento | 2.0 | 0.15 | 0.04 | cesta (conforto), exército |
| 3 | frutas | Frutas | sustento | 1.4 | 0.30 | 0.08 | cesta, vinho |
| 4 | sal | Sal | sustento | 3.0 | 0 | 0 | cesta, exército, pesca/gado (conservar) |
| 5 | madeira | Madeira | materiais | 1.0 | 0.01 | 0 | obras, oficinas, carvoaria, porto |
| 6 | pedra | Pedra | materiais | 1.2 | 0 | 0 | obras, estradas, ferramentas primitivas |
| 7 | argila | Argila | materiais | 0.6 | 0 | 0 | olaria |
| 8 | la | Lã | materiais | 2.0 | 0.02 | 0 | tecelaria, cesta (roupa crua) |
| 9 | linho | Linho | materiais | 1.8 | 0.02 | 0 | tecelaria, papelaria |
| 10 | cobre | Cobre | metais | 4.0 | 0 | 0 | fundição, ferraria (cobre) |
| 11 | estanho | Estanho | metais | 12.0 | 0 | 0 | fundição |
| 12 | ferro | Ferro | metais | 5.0 | 0 | 0 | ferraria, armeiro, exército |
| 13 | ouro | Ouro e prata | metais | 25.0 | 0 | 0 | ourivesaria, Mercado (cunhagem/Tesouro) |
| 14 | cavalos | Cavalos | estratégicos | 15.0 | 0.02 | 0.01 | exército, caravanas (Mercado) |
| 15 | piche | Carvão e piche | estratégicos | 2.5 | 0 | 0 | ferraria (ferro), fundição (fole), porto |
| 16 | bronze | Bronze | oficina | 10.0 | 0 | 0 | ferraria, armeiro |
| 17 | ferramentas | Ferramentas | oficina | 6.0 | 0.01 | 0 | insumo de ferramentas, obras |
| 18 | armas | Armas | oficina | 9.0 | 0.01 | 0 | exército |
| 19 | moveis | Móveis | oficina | 7.0 | 0.01 | 0 | cesta (conforto/luxo) |
| 20 | tecidos | Tecidos | oficina | 4.0 | 0.01 | 0 | cesta (roupa), exército |
| 21 | ceramica | Cerâmica | oficina | 2.0 | 0 | 0 | cesta, templo, escola, adega |
| 22 | pao | Pão | oficina | 1.6 | 0.30 | 0.10 | cesta |
| 23 | vinho | Vinho e cerveja | oficina | 3.0 | 0.04 | 0.01 | cesta, templo |
| 24 | papel | Papel | oficina | 6.0 | 0.01 | 0 | escola, cesta letrado |
| 25 | incenso | Incenso | luxo | 18.0 | 0 | 0 | templo (→ Fé), cesta letrado |
| 26 | seda | Seda | luxo | 30.0 | 0 | 0 | cesta luxo |
| 27 | tinturas | Tinturas | luxo | 14.0 | 0 | 0 | tecelaria (tingidos), cesta luxo |
| 28 | joias | Joias | luxo | 40.0 | 0 | 0 | cesta luxo, templo (oferenda) |
| 29 | especiarias | Especiarias | luxo | 22.0 | 0.01 | 0 | cesta luxo/conforto |

Cores e glifos ficam em `catalog.ts` (econ-data); ui-econ desenha um glifo SVG por bem.

## 2. Jazidas e potenciais de área (econ-data, `deposits.ts`)

Dois tipos de fonte de extração:

**A. Potenciais de área** (por assentamento, 0..255 cada, `AREA_POTENTIAL`): calculados das células da grade dentro do raio `30 km × √(stage+1)` ao fundar, ao mudar de estágio e, anualmente, para assentamentos na faixa do Saara (lat 15–33°N, lon −17–35°E) porque o Saara Verde muda (`saharaGreen()` multiplica umidade efetiva).
- `campos` = média de `fertility`.
- `pasto` = fração de células plain/hills com moisture 0.2–0.6 (estepe, pradaria) × (1 − ice).
- `pomar` = fração com tempC 12–28 e moisture ≥ 0.35 (ou rio nível ≥ 3).
- `pesca` = 1 se `coastKm ≤ 15` (mar) senão `river/12` do maior rio no raio.
- `mata` = fração forest (+0.5 × marsh).
- `rocha` = fração hills + mountain.
- `barro` = fração com rio ≥ 2 ou marsh.

**B. Jazidas pontuais** (miniaturas no mapa, modo Recursos), geradas uma vez na criação do mundo com `createRng(mixSeed(seed, "deposits"))`, ordem por célula ascendente; cada uma com `richness` 0.5–2 (`0.5 + 1.5·r²`), reserva para minas `richness × 8000` unidades (−1 = renovável). Uma jazida por célula; distância mínima 150 km entre jazidas do mesmo bem.

| bem | regra (células elegíveis da grade) | alvo | revela com |
|---|---|---:|---|
| cobre | hills/mountain, slope ≥ 1.5°, lat −45..60 | 120 | — |
| estanho | ancoradas em regiões reais conhecidas de estanho (lat/lon: 50.3,−5.2; 50.5,13; 42.5,−7.5; 37.5,34.5; 34.5,66; 4.5,101.5; 25,103; −18,−66; 9.8,8.9): escolhe 8 de 9 pela seed, encaixa na célula hills/mountain mais próxima | 8 | — |
| ferro | hills/forest/marsh, lat −50..65 | 250 | metalurgia |
| ouro | célula mountain/hills com rio ≥ 2 (aluvião) | 60 | — |
| sal | costa (`coastKm ≤ 15`) com moisture < 0.35 e tempC > 12, ou bacia desértica com lago | 90 (renovável) | — |
| cavalos | plain, Köppen estepe (BSk/BSh/Dfb/Dwb), lat 35–58 | 60 (renovável) | cavalo |
| piche | forest Köppen D* ou hills com forest no anel | 100 | metalurgia |
| incenso | desert/semiárido lat 10–25N a ≤ 400 km da costa | 15 (renovável) | — |
| seda | Köppen Cfa/Cwa, lat 20–40N, lon > 90E | 15 (renovável) | tecelagem |
| especiarias | Köppen Af/Am costeiro, lat −15..20, lon > 70E | 25 (renovável) | — |
| tinturas | costa Csa (múrex) ou Af/Aw (índigo) | 40 (renovável) | — |

Saara Verde: 6 jazidas extra de cavalos/gado-pasto na faixa do Saara com `needsGreen = 0.5`; somem (Crônica "a areia engoliu…") quando o verde cai abaixo. Minas se esgotam (`reserve → 0`: evento `depositExhausted`, prédio para). Jazida só é exibida/explorável para o reino que tem a `revealIdea` (o render recebe só as reveladas pelo jogador).

## 3. Catálogo de construções (econ-data, `catalog.ts`)

Workers por nível em pessoas `[camponês, artesão, letrado]`. Inputs/outputs por nível por mês em eficiência 1. `tools` = ferramentas consumidas por nível/mês para o bônus de ferramentas. `out −1` = bem da jazida. Custo por nível: `obra` pontos + bens (padrão: extração 20 madeira + 5 ferramentas + 40 obra; oficina 30 madeira + 20 pedra + 10 ferramentas + 80 obra; instituição 60 pedra + 30 madeira + 15 ferramentas + 120 obra). `maxLevel` 5 salvo indicação; extração de área limitada a `ceil(potencial/255 × 5)`, de jazida a `ceil(richness × 2.5)`.

### Extração (16)
| # | key | nome | fonte | métodos (ideia) → in ⇒ out, workers, tools |
|---|---|---|---|---|
| 0 | fazenda | Fazenda | área campos | **Roça** (—): ⇒ 12 grão, [400,0,0], 0 · **Arado** (alavanca): ⇒ 18 grão, [400,0,0], 1 · **Campos irrigados** (irrigacao): 1 madeira ⇒ 26 grão, [450,20,0], 1 |
| 1 | pomar | Pomar | área pomar | **Colheita** (—): ⇒ 8 frutas, [300,0,0] · **Pomar irrigado** (irrigacao): ⇒ 13 frutas, [300,20,0], 1 |
| 2 | pastagem | Pastagem | área pasto | **Rebanho** (—): ⇒ 5 gado, [250,0,0] · **Tosquia** (tecelagem): ⇒ 4 gado + 4 lã, [250,20,0], 0.5 · **Rebanho salgado** (moeda): 0.5 sal ⇒ 7 gado + 2 lã, [250,30,0], 0.5 |
| 3 | pesqueiro | Pesqueiro | área pesca | **Redes** (—): ⇒ 8 peixe, [250,0,0] · **Barcos à vela** (vela): 0.5 madeira ⇒ 13 peixe, [250,30,0], 0.5 |
| 4 | linhal | Linhal | área campos (+barro) | **Linho de várzea** (—): ⇒ 5 linho, [300,0,0] · **Linho irrigado** (irrigacao): ⇒ 8 linho, [300,20,0], 0.5 |
| 5 | lenhadores | Lenhadores | área mata | **Machado de pedra** (—): ⇒ 10 madeira, [250,0,0] · **Machado de metal** (cobre): ⇒ 16 madeira, [250,0,0], 1 |
| 6 | pedreira | Pedreira | área rocha | **Lascar** (—): ⇒ 6 pedra, [300,0,0] · **Cunhas e alavancas** (alavanca): ⇒ 11 pedra, [300,20,0], 1 · **Pedra talhada** (geomancia, só antes do Silêncio): ⇒ 15 pedra, [250,20,5], 0.5 |
| 7 | barreiro | Barreiro | área barro | **Barro do rio** (—): ⇒ 10 argila, [200,0,0] |
| 8 | mina | Mina | jazida cobre/estanho/ferro/ouro | **Picareta** (cobre): ⇒ 3 [−1], [400,10,0], 1 · **Galerias escoradas** (metalurgia): 1 madeira ⇒ 5 [−1], [400,40,0], 1.5 · **Bombas d'água** (matematica): 1 madeira + 0.5 piche ⇒ 7 [−1], [400,60,5], 2. Ouro rende ×0.25; estanho ×0.5. |
| 9 | salina | Salina | jazida sal | **Evaporação** (—): ⇒ 3 sal, [200,0,0] · **Tanques de barro** (ceramica): 1 argila ⇒ 5 sal, [200,20,0], 0.5 |
| 10 | haras | Haras | jazida cavalos | **Manada solta** (cavalo): 2 grão ⇒ 1 cavalos, [150,20,0] · **Criação seletiva** (arcoMontado): 3 grão + 0.2 sal ⇒ 2 cavalos, [150,40,0], 0.5 |
| 11 | carvoaria | Carvoaria | jazida piche | **Fossa de carvão** (—): 4 madeira ⇒ 3 piche, [200,10,0] · **Destilação de piche** (metalurgia): 3 madeira ⇒ 5 piche, [200,40,0], 1 |
| 12 | incensal | Bosque de incenso | jazida incenso | **Sangria das árvores** (—): ⇒ 1 incenso, [200,10,0] · **Bosque sagrado** (astromancia): ⇒ 1.6 incenso, [200,10,5] |
| 13 | sericultura | Sericultura | jazida seda | **Bicho-da-seda** (tecelagem): 2 frutas ⇒ 0.6 seda, [200,60,0] · **Fiação fina** (matematica): 2 frutas ⇒ 1 seda, [200,80,5], 0.5 |
| 14 | especiaria | Plantação de especiarias | jazida especiarias | **Colheita** (—): ⇒ 0.8 especiarias, [250,0,0] · **Secagem e salga** (vela): 0.2 sal ⇒ 1.3 especiarias, [250,30,0] |
| 15 | corantes | Coleta de corantes | jazida tinturas | **Múrex e índigo** (—): 0.2 sal ⇒ 0.6 tinturas, [150,40,0] · **Cubas** (ceramica): 0.2 sal + 0.3 cerâmica ⇒ 1 tinturas, [150,60,0], 0.5 |

### Oficinas (10)
| # | key | nome | métodos |
|---|---|---|---|
| 16 | fundicao | Fundição | **Bronze ao cadinho** (bronze): 2 cobre + 0.4 estanho ⇒ 2 bronze, [100,100,0], 0.5 · **Fole** (metalurgia): 2 cobre + 0.3 estanho + 1 piche ⇒ 3 bronze, [100,120,0], 1 |
| 17 | ferraria | Ferraria | **Pedra e osso** (—): 2 pedra + 1 madeira ⇒ 1 ferramentas, [50,80,0] · **Cobre batido** (cobre): 1 cobre + 1 madeira ⇒ 2 ferramentas, [50,100,0] · **Bronze** (bronze): 1 bronze + 1 madeira ⇒ 3 ferramentas, [50,120,0], 0.5 · **Ferro** (ferro): 1 ferro + 1 piche ⇒ 4 ferramentas, [50,140,0], 0.5 (4 métodos: exceção) |
| 18 | armeiro | Armeiro | **Lanças de pedra** (—): 2 pedra + 2 madeira ⇒ 1 armas, [50,80,0] · **Lâminas de bronze** (bronze): 1 bronze + 1 madeira ⇒ 2 armas, [50,120,0], 0.5 · **Lâminas de ferro** (ferro): 1 ferro + 0.5 piche + 1 madeira ⇒ 3 armas, [50,140,0], 0.5 |
| 19 | marcenaria | Marcenaria | **Talha** (—): 3 madeira ⇒ 1 móveis, [0,80,0], 0.5 · **Torno e encaixe** (alavanca): 3 madeira ⇒ 2 móveis, [0,100,0], 1 · **Marchetaria** (matematica): 3 madeira + 0.1 joias ⇒ 2.5 móveis, [0,110,10], 1, minInstrução 0.2 |
| 20 | tecelaria | Tecelaria | **Fuso de mão** (—): 2 lã ou 2 linho (substituição) ⇒ 1 tecidos, [100,60,0] · **Tear** (tecelagem): 2 lã/linho ⇒ 2 tecidos, [60,100,0], 0.5 · **Tecidos tingidos** (moeda): 2 lã/linho + 0.2 tinturas ⇒ 2.5 tecidos, [60,120,0], 0.5. Lã e linho entram como `inputs` alternativos: o catálogo lista os dois e `production.ts` usa o mais barato na Feira (substituição de insumo). |
| 21 | olaria | Olaria | **Fogueira** (—): 3 argila + 1 madeira ⇒ 2 cerâmica, [60,40,0] · **Forno** (ceramica): 3 argila + 1 madeira ⇒ 4 cerâmica, [40,80,0], 0.5 · **Torno de oleiro** (matematica): 3 argila + 0.5 piche ⇒ 5 cerâmica, [40,100,0], 1 |
| 22 | moinho | Moinho e forno | **Pilão** (—): 3 grão + 0.5 madeira ⇒ 3 pão, [100,20,0] · **Mó de pedra** (alavanca): 3 grão + 0.3 madeira ⇒ 4 pão, [60,40,0], 0.5 · **Roda d'água** (hidromancia OU matematica: idea "matematica"; hidromancia dá +10% via IdeaBoost): 3 grão ⇒ 4.5 pão, [40,50,0], 1, só com rio ≥ 2 |
| 23 | adega | Adega e cervejaria | **Cerveja** (—): 3 grão ⇒ 2 vinho, [60,40,0] · **Vinho em ânforas** (ceramica): 3 frutas + 0.5 cerâmica ⇒ 3 vinho, [60,60,0], 0.5 |
| 24 | papelaria | Papelaria | **Folhas de linho** (escrita): 2 linho ⇒ 1 papel, [20,60,10], 0.5 · **Folhas prensadas** (alfabeto): 2 linho + 0.2 argila ⇒ 2 papel, [20,80,10], 1, minInstrução 0.2 |
| 25 | ourivesaria | Ourivesaria | **Ourives** (cobre): 1 ouro ⇒ 1.2 joias, [0,60,5], 0.3 · **Lapidação** (moeda): 1 ouro + 0.2 tinturas ⇒ 2 joias, [0,80,10], 0.5, minInstrução 0.2 |

### Instituições (6)
| # | key | nome | métodos (consumo ⇒ efeito por nível) |
|---|---|---|---|
| 26 | escola | Escola | **Casa de escribas** (escrita): 1 papel + 0.5 cerâmica ⇒ instrução 0.02, [0,10,40] · **Escola do alfabeto** (alfabeto): 1.5 papel ⇒ instrução 0.04, [0,10,60] · **Academia** (filosofia, minStage 3): 2 papel + 0.2 incenso ⇒ instrução 0.07 + lealdade 0.1, [0,20,100] |
| 27 | templo | Templo | **Altar** (—): 0.3 incenso + 0.5 cerâmica ⇒ Fé 1, lealdade 0.2, [20,0,20] · **Templo de pedra** (matematica): 0.6 incenso + 0.5 vinho + 0.2 joias ⇒ Fé 2, lealdade 0.4, [20,20,40] · **Oráculo** (astromancia, só antes do Silêncio): 1 incenso ⇒ Fé 2.5, Lume 0.5/ano, [0,0,60] |
| 28 | armazem | Armazém | **Celeiro** (—): 0.5 madeira ⇒ armazém 1, [20,10,0] · **Silos selados** (ceramica): 0.3 cerâmica ⇒ armazém 2, [20,10,0] |
| 29 | mercado | Mercado | **Praça** (—): 0.5 madeira ⇒ comércio +150, [0,40,0] · **Caravanas** (cavalo): 0.2 cavalos + 1 grão ⇒ comércio +400, [20,60,0] · **Casa da moeda** (moeda): 0.2 ouro ⇒ comércio +500 e +0.1 moeda/1000 hab ao Tesouro, [0,60,20] |
| 30 | porto | Porto (costeiro) | **Cais** (—): 1 madeira ⇒ comércio +300 (mar), [40,40,0] · **Estaleiro** (vela): 1 madeira + 0.5 piche ⇒ comércio +800 (mar), [60,80,0], 0.5 |
| 31 | estrada | Estrada | **Trilha batida** (—): 0.3 madeira ⇒ comércio +100 (terra) e roadFactor 1.2 no raio, [40,0,0] · **Estrada calçada** (estradas): 0.5 pedra ⇒ comércio +250 e roadFactor 1.6, [40,10,0] · obra +20/mês |

Toda construção tem 1 nível de obra adicional: `obraCap` da cidade = `20 + pop/1000 × 4` pontos/mês × (1 + 0.5 × satisfação de ferramentas da obra) + Estrada.

**IdeaBoost** (multiplicador extra, aditivo): matematica +5% oficinas · metalurgia +10% mina/fundição/ferraria/armeiro · irrigacao +5% fazenda/pomar/linhal · calendario +5% fazenda · alavanca +5% extração · moeda +5% mercado/porto · estradas +10% estrada · hidromancia +10% moinho/fazenda (só antes do Silêncio) · geomancia +10% pedreira/mina (só antes do Silêncio) · escritaViva +15% escola (antes do Silêncio).

`methodsMask` de um lote = métodos cuja `idea` o reino adotou (`ideasMask` bit). Quando uma Ideia é adotada, `methodUnlocked` gera toast; o **bot e o investimento orgânico trocam para o melhor método desbloqueado com insumos disponíveis**; o jogador troca à mão (o HUD sugere).

## 4. Fórmulas (econ-core, `production.ts`)

Por lote, uma vez por ciclo (no slot da cidade):

```
staff     = min(1, empregados / (workers × level))   // empregos preenchidos por camada, camponês primeiro
inSat     = min over inputs (disponível / necessário)  // compra do estoque da cidade; falta → compra na Feira (preço)
toolsSat  = tools > 0 ? min(1, ferramentas disponíveis / (tools × level)) : 0
toolsMul  = 1 + 0.5 × toolsSat
instrMul  = instr ≥ minInstr ? 1 + min(0.2, 0.5 × (instr − minInstr)) : 0.5 + 0.5 × instr / minInstr
ideaMul   = 1 + Σ IdeaBoost aplicáveis
depMul    = richness (jazida) | potencial/255 × 1.5 (área)
eff       = staff × toolsMul × instrMul × ideaMul × depMul
output    = qtyOut × level × eff × inSat
inputs consumidos = qtyIn × level × staff × inSat; ferramentas = tools × level × staff × toolsSat
```

- **Receita** = Σ output × preço Feira × (1 + subsídio); **custo** = insumos × preço + salários + imposto de produção + imposto do bem.
- **Salário** por camada (moedas / 1000 trabalhadores / mês): começa em `wageFloor × custo da cesta de sobrevivência`. Mensal: lucro > 0 → wage × 1.03 (máx. 3× piso); lucro < 0 → wage × 0.97 (mín. piso). Lucro < 0 por 6 meses e staff < 0.3 → `workshopClosed` (nível −1; oficinas orgânicas somem no nível 0).
- **Empregos:** a cidade distribui sua população por camada entre os lotes (ordem: maior lucro/trabalhador primeiro). Camponeses sem emprego fazem **subsistência**: 6 grão/1000/mês × fertilidade × (1 + 0.5 × campos/255) (sem salário, não paga imposto de produção).
- **Mobilidade entre camadas** (mensal, por cidade): se há vagas de artesão sobrando e SoL camponês ≥ 3 → 1% da pop camponesa vira artesã; letrado exige `instrução ≥ 0.15` e vagas de letrado; desemprego > 20% numa camada → 1% desce uma camada. Partilhas iniciais: 92/7/1% (aldeia), 80/16/4% (cidade).

### Mercado (econ-market, `market.ts`)

```
price[f][g] = base[g] × clamp((D + 1) / (S + 1)) ^ 0.75, 0.2, 5)   // D,S = demanda/oferta acumuladas no ciclo anterior
price suavizado: p ← p + 0.35 × (alvo − p)
```
Oferta = produção vendida + estoque acima de 3 meses de uso; demanda = cestas + insumos + exército + obras + templos. Compras e vendas dentro da Feira são liquidadas na hora contra o estoque agregado da Feira (soma dos estoques das cidades; a cidade compra primeiro do próprio celeiro, depois de outras cidades da Feira em ordem de id); `S`/`D` acumuladores duplos (cur/prev) por Feira.

### Camadas e padrão de vida (econ-core, `pops.ts`)

Necessidades (substituição por `factor`; compra-se a combinação mais barata em `preço/factor`, enchendo pelo mais barato até o estoque da Feira acabar, depois o próximo):
- **comida**: grão 1, pão 1.3, peixe 1.1, gado 1.5, frutas 0.8
- **sal**: sal 1, especiarias 0.5
- **roupa**: tecidos 1, lã 0.4, linho 0.4
- **utensilios**: cerâmica 1, móveis 1.5
- **bebida**: vinho 1, frutas 0.3
- **devocao**: incenso 1, joias 0.5 (indireto: templos)
- **leitura**: papel 1
- **adorno**: joias 1, seda 1, tinturas 0.6, móveis 0.5
- **sabor**: especiarias 1, sal 0.3, vinho 0.4
- **montaria**: cavalos 1

Cestas (unidades de necessidade / 1000 pessoas da camada / mês):

| camada | sobrevivência | conforto | luxo | wageFloor | SoL esperado | poupança |
|---|---|---|---|---:|---:|---:|
| camponês | comida 3, sal 0.1, roupa 0.1 | utensílios 0.1, bebida 0.2, comida +0.6 (gado) | adorno 0.02, sabor 0.02 | 1.0 | 4 | 0.02 |
| artesão | comida 3, sal 0.15, roupa 0.2 | utensílios 0.3, bebida 0.4, leitura 0.02 | adorno 0.1, sabor 0.08, montaria 0.01 | 1.6 | 5.5 | 0.10 |
| letrado | comida 3.2, sal 0.2, roupa 0.4 | utensílios 0.5, bebida 0.6, leitura 0.3, devoção 0.1 | adorno 0.4, sabor 0.3, montaria 0.05 | 3.0 | 7 | 0.20 |

Ordem de compra: sobrevivência inteira → conforto → luxo, limitado pela renda (salário − imposto per capita + subsistência em espécie). **SoL** = 4 × satSobrev + 4 × satConforto + 2 × satLuxo (0..10), suavizado 0.3/mês.

Efeitos do SoL (por camada, ponderado pela pop):
- **Crescimento**: multiplica o crescimento logístico da sociedade por `0.4 + 0.12 × SoL` (via `addPop` delta mensal); satSobrev < 0.6 → perda `(0.6 − sat) × 1%` da pop/mês e, com < 0.4 por 2 meses, evento **famine**.
- **Lealdade**: `addLoyalty(id, (SoL − esperado) × 0.05)` por mês (inquietação usa a lealdade que já existe).
- **Instrução**: alvo = Σ escolas × instrução/(pop/1000) com teto 1; `instr += (alvo − instr) × 0.05` por mês; sem escolas decai 0.002/mês.
- **Migração** (mensal, só dentro do mesmo reino e da mesma Feira ou Feiras vizinhas): o assentamento manda `0.5% × max(0, SoLdest − SoLsrc − 1) / 10` da sua pop para o vizinho de maior SoL com espaço (`cap − pop > 0`); fronteira entre reinos só com SoL ≥ 3 pontos de diferença e metade da taxa.

### Investimento orgânico (econ-core, `construction.ts`)

A cada 3º ciclo de uma cidade: artesãos e letrados acumulam `poupança += renda × saveRate`. Se `poupança ≥ custo de 1 nível` do melhor candidato (lote livre ou nível +1 de prédio próprio) com **ROI estimado** (`(receita − custo) × 12 / custo` aos preços atuais da Feira) ≥ 15% → paga e começa a obra (`lotOwner` 1/2). Candidatos: oficinas e extrações desbloqueadas pelo reino; instituições nunca (só a coroa). Lucro de prédios orgânicos vai à poupança do dono; da coroa, ao Tesouro.

### Impostos e subsídios (econ-market, `fiscal.ts`)

- **Por cabeça** por camada, nível 0..4: `[0, 0.05, 0.1, 0.2, 0.35]` × renda da camada; nível ≥ 3 dá −0.1/−0.3 de lealdade/mês.
- **Produção**: 0..50% do lucro positivo dos prédios.
- **Comércio**: tarifa 0..50% do valor que cruza a fronteira (rota orgânica ou tratado), cobrada pelo reino importador; pedágio sobre trânsito = metade.
- **Por bem** `r ∈ [−500, +500]%`: em cada venda de `v` moedas do bem dentro do reino, o Tesouro recebe `max(r,0)/100 × v` (pago pelo comprador: preço efetivo × (1 + r/100)) ou paga `max(−r,0)/100 × v` ao produtor (subsídio). Subsídio sem Tesouro (Tesouro ≤ 0) é cortado proporcionalmente.
- **Terra** (compatibilidade M2): a renda antiga de `war/economy.ts` vira a linha "terra" do orçamento com peso 0.5; o resto da receita passa a vir dos impostos acima. Upkeep do exército continua saindo do Tesouro.

## 5. Feiras (econ-market, `market.ts`)

Recalculadas no dia 200 de cada ano e quando uma cidade muda de dono (marcadas sujas, reconstruídas no slot seguinte). Uma Feira = componente conexo de assentamentos **do mesmo reino** com aresta entre A e B se `dist ≤ 220 km × roadFactor médio` (terra), ou mesmo rio (ambos a ≤ 1 célula de rio ≥ 4 conectados por células de rio) até 600 km, ou ambos costeiros com Porto até 500 km. Componente > 40 cidades → partir pelos 40 maiores hubs (cada cidade vai ao hub mais próximo). Hub = maior pop. Nome "Feira de <hub>". Cor = hash do id do hub em paleta de 16 tons pintados. Ids de Feira reutilizados em ordem ascendente; `feira` 0 = isolada (cidade sozinha vira Feira própria quando tem ≥ 1000 hab).

## 6. Comércio orgânico (econ-market, `trade.ts`)

- **Rotas** = pares de Feiras cujos hubs estão a ≤ 900 km (terra/rio) ou ≤ 2500 km (mar, ambos com Porto); lista reconstruída com as Feiras; no máximo 6 rotas por Feira (as mais curtas).
- **Capacidade** mensal = `120 × (comércio de Mercado/Porto/Estrada dos dois hubs) / 100 × modo` onde modo terra 1, rio 1.5, mar 2.5 (com Vela; sem Vela mar só ≤ 600 km). Distância reduz: × `600 / max(600, km)`.
- **Fluxo** por bem, no slot da rota (`routeIndex % 30`): `gap = (pB − pA × (1 + atrito)) / pA` com atrito = `0.1 + km/3000 + tarifa`; se gap > 0, `q = cap_restante × min(1, gap / 0.6) × peso`, limitado ao estoque excedente de A (acima de 2 meses de uso). Bens em ordem decrescente de gap (sem sort: 3 passadas no máximo; sem alocar). O mercador lucra a diferença (vai à poupança dos artesãos do hub exportador).
- **Bloqueio**: reinos em guerra entre si, ou rota a ≤ 80 km de uma Rascunho ativa (perde 50%), ou cidade sitiada → evento `routeClosed` (uma vez por par por guerra).
- **Primeira chegada** de um bem num reino → `goodArrived` (Crônica: "O primeiro incenso chega a …").

## 7. Tratados comerciais (econ-market, `treaties.ts`)

Termos `TreatyTerms` (bem, qtd/mês, preço, meses, direção). Estado: `proposed → active → expired|broken|cancelled|refused`. Mensal (slot `id % 30`): o exportador tira do estoque do seu reino (Feira da capital primeiro) até `qty`; o importador paga `qty_entregue × price` (Tesouro → Tesouro, tarifas não incidem). Entrega < 50% por 3 meses ou guerra entre as partes → `broken` (−10 de opinião/lealdade na capital). Proposta da IA ao jogador: carta com `awaitingPlayer`, expira em 60 dias. IA aceita se `preço ≥ preço da sua Feira × 1.1` (vendendo) ou `≤ × 0.9` (comprando) e tem excedente/falta; IA propõe quando tem falta de um bem de sobrevivência ou estratégico (armas, cavalos, estanho) e um vizinho em paz tem excedente — no máximo 1 proposta por reino por ano. Máx. 8 tratados ativos por reino.

## 8. Exército (econ-integration)

Por 1000 homens por mês (do estoque da Feira da capital e depois das outras do reino): grão 3, sal 0.1, tecidos 0.1, armas 0.15, ferro 0.05, gado 0.2 (opcional, conforto), cavalos `0.3 × cavalryShare`. `armySupply` = média ponderada da satisfação (grão 0.35, armas 0.3, cavalos 0.15, tecidos 0.1, sal 0.05, ferro 0.05). `armyQualityMul = 0.7 + 0.3 × armySupply` multiplicado na qualidade das unidades (hook em `war/engine.ts` onde a qualidade da Ideia já entra). Recrutar consome 1 armas + 0.5 tecidos por 1000 homens de uma vez.

## 9. Nível de detalhe (LOD)

Tier recalculado no dia 200 do ano: **completo** = reino do jogador + reinos com algum assentamento a ≤ 1500 km de um assentamento do jogador + reinos com tratado ativo. **Agregado** = o resto: o reino vira um livro único (`RealmLedger`: estoque por bem, pop por camada, contagem de prédios por (prédio, método), poupança, SoL), processado no slot `polityId % 30` com as mesmas fórmulas sobre totais, uma Feira virtual por reino. Ao subir para completo, os prédios agregados são distribuídos pelas cidades proporcional à pop (determinístico por id); ao descer, somados. Espectador (sem dinastia): todos agregados exceto os 20 maiores reinos.

## 10. Cadência (slot = `day % 30`)

| quando | o quê | dono |
|---|---|---|
| todo dia | cidades com `slotIndex % 30 == slot` (produção, cestas, salários, SoL, migração, obra, spoil) | econ-core |
| todo dia | Feiras com `id % 30 == slot`: preço a partir de `prev`, troca cur/prev | econ-market |
| todo dia | rotas com `idx % 30 == slot`; tratados com `id % 30 == slot` | econ-market |
| todo dia | reinos com `polityId % 30 == slot`: impostos fechados, orçamento, exército, IA econômica, livros agregados | econ-market / econ-integration |
| slot 29 | amostra de histórico do jogador (e snapshot `history`/`map` marcados sujos) | econ-integration |
| dia 200 do ano | Feiras, rotas, LOD, potenciais da faixa do Saara, revelação de jazidas por Ideia | econ-market / econ-data / econ-integration |

Assentamento fundado: slot criado na hora (lotes vazios; aldeia nasce com 1 Fazenda nível 1 se campos > 0). Removido: estoque perdido, slot livre. Transferido (conquista): prédios ficam, `lotOwner` coroa → coroa do novo dono; estoques 50% saqueados para o Tesouro do conquistador.

## 11. Orçamento de desempenho

Meta: **≤ 0.06 ms/dia** para a economia inteira (sim já está em 0.60 vs 0.42). Regras: SoA tipada (layout em `types.ts`), nada de objetos/arrays/closures por dia (iteração com índices; scratch `Float32Array` de módulo), cada entidade uma vez por ciclo, sem `Map` no laço quente (`slotOf` Int32Array por id), sem `sort` por dia, string só em eventos. Snapshot: arrays reaproveitados (pool) e partes `null = inalterado`. Harness (`scripts/sim/`) mede `perfMsPerDay()` e falha acima de 0.08.

## 12. Snapshot (`SimSnapshot.economy`)

`EconSnapshot` em `types.ts`: Tesouro, orçamento (receitas por fonte, despesas), impostos, totais do reino (estoque/produção/consumo por bem), camadas (pop/SoL), instrução, `armySupply`, Feiras do jogador e vizinhas (preço/oferta/demanda por bem), `cities` (lotes com método, staff, eficiência, lucro, progresso, `methodsMask`; null = inalterado; reenvio no máximo a cada 10 dias), `deposits` reveladas (null = inalterado), até 200 fluxos de comércio, tratados, `history` (120 meses, null = inalterado), escalares de modo de mapa por assentamento (`map`), métodos desbloqueados (toast), `msPerDay`.

## 13. Ordens (`EconOrder`, membros da união `Order`)

`buildInLot` (paga bens do celeiro da cidade, falta → compra na Feira com o Tesouro; rejeita `noLot`, `noDeposit`, `methodLocked`, `noGoods`, `noWealth`), `demolish`, `setMethod` (`methodLocked`), `setGoodTax` (−500..500), `setStratumTax` (0..4), `setTradeTax` (tarifa 0..50, produção 0..50), `proposeTreaty`, `answerTreaty`, `cancelTreaty` (`noTreaty`), `fundTreasury`. Mesmas ordens para a IA (`source: "ai"`), registradas no replay.

**IA econômica** (`src/game/sim/ai/economy.ts`, econ-integration): no slot do reino, no máximo 1 ordem de obra por mês: maior ROI entre (a) instituição em falta (Armazém se spoil > 10%, Escola se tem escrita e instr < 0.1, Templo se lealdade baixa, Mercado/Porto no hub), (b) extração/oficina com preço da Feira > 1.3 × base; troca para o melhor método desbloqueado; ajusta imposto por cabeça para manter Tesouro ≥ 6 meses de upkeep; subsidia (−50%) armas/grão em guerra com falta.

## 14. Crônica econômica

Tipos novos em `ChronicleEventType`: `famineEcon` ("Fome em X: o celeiro está vazio"), `priceSpike` (preço ≥ 3× base: "O sal triplica de preço na Feira de X"), `routeClosed` ("A guerra fecha a rota entre X e Y"), `goodArrived`, `depositExhausted` ("A mina de cobre de X se esgota"), `tradeTreaty` (assinado/rompido). Causa nova `market`. Limite: 1 evento por tipo por reino por ano (fora do jogador: só `famineEcon` em cidades ≥ Vila e `depositExhausted` de estanho).

## 15. Modos de mapa e render (render-econ, `src/game/render/economy/**`)

- **Recursos**: miniaturas de jazida em escala fixa em km (pilhas de minério cobre/estanho/ferro brilhando, salinas brancas, manadas de cavalos animadas, bosques de incenso com fumaça, amoreiras, especiarias), esgotadas acinzentadas; ícones de bem flutuando ao aproximar.
- **Feiras**: lavagem de cor por Feira (pintada, bordas de tinta) + hub com tenda de feira animada.
- **Prosperidade**: SoL 0..10 (vermelho-ocre → verde-ouro) em halos por cidade.
- **Instrução**: halos azul-tinta.
- **Fluxos**: caravanas (terra), barcas (rio), velas (mar) animadas ao longo dos fluxos mais fortes, espessura ∝ qtd; tratados em linha dourada pontilhada; rotas bloqueadas em vermelho tracejado.
- **Lotes na cidade**: ao aproximar de uma cidade do jogador, pequenas construções (modelo por `BuildingDef.model`) em anel ao redor, fumaça em oficinas ativas, andaime em obras.

## 16. UI (ui-econ, `src/ui/hud/economy/**`) — PC-first

**Livro de Contas do Reino** (atalho `L`, abas): Estoque (tabela 30 bens: estoque, produção, consumo, saldo, sparkline) · Produção (cadeia de produção em grafo: jazidas → oficinas → cestas/exército, com gargalos em vermelho) · Mercado (preços por Feira, oferta×demanda em barras, gráfico de preço 10 anos, comparação entre Feiras) · Impostos e incentivos (slider −500..+500 por bem com previsão de receita, níveis por camada, tarifa/produção) · População e instrução (pirâmide por camada, SoL por cesta, desemprego, migração) · Orçamento (receitas/despesas empilhadas, Tesouro ao longo do tempo) · Tratados (lista, propor: bem/qtd/preço/meses/direção, cartas da IA) · Gráficos (qualquer série do `history`, até 4 sobrepostas).
**Cartão de cidade**: grade de lotes (construir com catálogo filtrado por jazidas/área/Ideias, métodos com selo da Ideia que desbloqueia e efeito previsto, demolir), celeiro, camadas, instrução. Toasts de método desbloqueado. Sons (ui-econ em `src/game/audio/**`): moedas ao arrecadar, martelo/obra concluída, sino de feira, selo de tratado, rumor de fome; tudo com Web Audio procedural no estilo existente. Mobile: Livro em tela cheia com abas roláveis.

## 17. Divisão de arquivos (6 builders)

| builder | arquivos (dono exclusivo) | entrega |
|---|---|---|
| **econ-data** | `src/game/sim/economy/catalog.ts`, `deposits.ts` | `GOODS: GoodDef[]` (30), `NEEDS`, `STRATA: StratumDef[]`, `BUILDINGS: BuildingDef[]` (32, §3), `IDEA_BOOSTS`, helpers `goodByKey`, `buildingByKey`, `methodsMaskFor(building, ideasMask)` (resolve idea key → índice via `IDEAS`); `generateDeposits(grid, seed): Deposit[]`, `areaPotentials(grid, cell, stage, saharaGreen, out: Uint8Array, off)`, `depositsNear(deposits, lon, lat, km, out)`; selftest (todo bem tem sink e fonte; todo método válido). |
| **econ-core** | `src/game/sim/economy/production.ts`, `pops.ts`, `construction.ts` | SoA de slots (§types), produção (§4), empregos/salários, cestas/SoL/crescimento/lealdade/instrução/migração, obras e investimento orgânico; funções puras sobre o estado, chamadas por `index.ts`; codec das partes. |
| **econ-market** | `src/game/sim/economy/market.ts`, `trade.ts`, `fiscal.ts`, `treaties.ts` | Feiras e preços, rotas e fluxos, impostos/subsídios/orçamento, tratados; codec das partes. |
| **econ-integration** | `src/game/sim/economy/index.ts` (`createEconomy(): EconomyApi`), wiring aditivo em `Simulation.ts`, `worker.ts`, `protocol.ts`, `SimClient.ts`, save/checkpoint, roteamento das ordens, `src/game/sim/ai/economy.ts`, hooks do exército (qualidade/recrutamento em `war/`), mapeamento `EconEvent → ChronicleEvent`, LOD, histórico, snapshot, métricas no harness `scripts/sim/` (perf ms/dia, bens sem destino, fomes, preços extremos) | economia rodando 1000 anos determinística |
| **render-econ** | `src/game/render/economy/**` (+ registro aditivo em `WorldRenderer.ts`/`layers.ts`) | modos Recursos/Feiras/Prosperidade/Instrução, jazidas, fluxos animados, lotes nas cidades |
| **ui-econ** | `src/ui/hud/economy/**` (+ montagem aditiva no HUD/MapModeToggle), sons econômicos em `src/game/audio/**` | Livro de Contas, cartão de cidade com lotes, propostas de tratado, gráficos, toasts, sons |

Contratos congelados: `types.ts` só recebe acréscimos (pedir ao arquiteto/integração). Os tipos de `Order`, `OrderRejectReason`, `ChronicleEventType`, `CauseKind` e `SimSnapshot.economy` já foram estendidos.
