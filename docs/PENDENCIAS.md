# Pendências abertas (atualizado em 2026-12-02)

Lista viva do que ficou aberto depois dos sprints da M2 e da M3. Entra na próxima passada antes de qualquer fase nova, salvo pedido do usuário.

## Desempenho (simulação)
- Custo por dia simulado em **0,60 ms** (meta ≤ 0,42) desde que as guerras reais aumentaram (797 guerras / 937 batalhas em 1000 anos no A7F3).
- `crown.monthly` p95 ≈ 11 ms (meta ≤ 1); `crown.daily` média 0,020 (meta ≤ 0,005).
- `war.daily` média 0,090 ms (meta ≤ 0,015), p95 0,44 (meta ≤ 0,3); `war.monthly` p95 0,48 (meta ≤ 0,3).
- Tick de influência p95 2,4 ms (meta ≤ 1,2), ~1000 ticks acima de 3 ms em 1000 anos.
- Snapshot p95 3,3–3,7 ms (meta ≤ 3,5).
- `society.yearly` é metade do custo anual; amortizar por mês (id % 12).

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
