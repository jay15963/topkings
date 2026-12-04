/**
 * Tutorial tab of the Enciclopédia: the first hour, step by step (GDD §6c golden rule:
 * every game update updates the Tutorial too). Text uses the same [[id|label]] markup.
 */
export interface TutorialStep {
  id: string;
  title: string;
  /** Short line under the title in the step list. */
  lead: string;
  body: string;
  /** Entry to open with "Ler mais". */
  entry?: string;
}

export const TUTORIAL: readonly TutorialStep[] = [
  {
    id: "criar-civilizacao",
    title: "Crie sua civilização",
    lead: "Opcional: bandeira, cor, nomes e lugar de início.",
    body:
      "Na tela inicial, **Criar civilização** deixa o povo com a sua cara: monte a [[bandeiras|bandeira]] (ou clique em **sortear**), escolha a cor do reino, o nome do reino, da Casa e da cultura. Na aba **Reino**, escolha no mapa onde começar (ou deixe sortear) e clique em **Fundar**.\n\nPrefere ir direto? Comece um mundo novo: o jogo sorteia tudo e você pode renomear na cerimônia.",
    entry: "criar-civilizacao",
  },
  {
    id: "nasce-um-povo",
    title: "Nasce um povo",
    lead: "Escolha o vale e una os clãs.",
    body:
      "Você começa como os anciãos de um bando de ~800 pessoas. Escolha um vale fértil (rios e costa ajudam) e celebre a cerimônia **Nasce um povo**: nome, estandarte e língua. Seu bando sai dela já como **reino**: a capital e três aldeias em volta, cada uma com o seu [[territorio-cidade|território]].\n\nDica: perto de um rio a comida cresce mais, e as [[nascentes|Nascentes]] por perto dão [[lume|Lume]].",
    entry: "dinastia",
  },
  {
    id: "tempo",
    title: "Domine o tempo",
    lead: "Pausa, as cinco luas e as Leis do Tempo.",
    body:
      "O [[astrolabio|Astrolábio]], no canto inferior direito, controla o tempo. **Espaço** pausa; **1 a 5** escolhem a lua. Pause sempre que precisar pensar: todas as ordens funcionam pausado.\n\nAs [[leis-do-tempo|Leis do Tempo]] pausam o jogo sozinhas quando algo importante acontece (eventos, guerras, batalhas). Comece na 3ª lua (1 mês/s) para sentir o ritmo.",
    entry: "astrolabio",
  },
  {
    id: "olhar",
    title: "Leia o mapa e os tooltips",
    lead: "Passe o mouse em tudo; segure 3 s para fixar.",
    body:
      "Arraste para mover a câmera e use a roda para o zoom. A tecla **M** troca o [[modos-de-mapa|modo de mapa]]: Recursos mostra as [[recursos|jazidas]] perto de você.\n\nTodo número tem um tooltip. Espere o anel dourado completar (**3 s**) e o tooltip [[tooltips|trava]]: aí leve o mouse para dentro e passe nas palavras sublinhadas para abrir outro por cima.",
    entry: "tooltips",
  },
  {
    id: "cidade",
    title: "Cuide da primeira cidade",
    lead: "Abra a janela da cidade e construa nos lotes.",
    body:
      "Clique na sua aldeia para abrir a **janela da cidade** (ou use **Construir unidades** e a lista de cidades no cartão do reino). Clicar no território, longe da aldeia, abre o cartão do reino: veja [[clicar-no-mapa|Clicar no mapa]]. Veja as [[camadas]] e o [[padrao-de-vida|padrão de vida]], o [[celeiro]] e os [[lotes]] livres.\n\nComece pela comida (Fazenda, Pesqueiro) e por materiais (Lenhadores, Pedreira, depois a Ferraria): o **1º nível** dessas obras sai só com obra e um pouco de Riqueza, mas do nível 2 em diante toda obra pede pedra, madeira e **ferramentas**, tiradas do celeiro da própria cidade. Escolha o [[foco]] **Crescer** no começo.",
    entry: "assentamentos",
  },
  {
    id: "dinheiro",
    title: "Equilibre o Tesouro",
    lead: "Livro de Contas, impostos e Orçamento.",
    body:
      "Abra o [[livro-de-contas|Livro de Contas]] na barra abaixo do cartão do reino. Em **Impostos**, mantenha níveis moderados: impostos altos derrubam a [[lealdade]]. Em **Orçamento**, veja as entradas e saídas do [[tesouro|Tesouro]] e os controles por setor.\n\nNo começo, deixe **educação** e **construção** altas e o **exército** médio; corte a **corte** se o dinheiro apertar.",
    entry: "orcamento",
  },
  {
    id: "teia-rotas",
    title: "Teia e Rotas da Coroa",
    lead: "Feiras ligadas, pedágios e rotas internas.",
    body:
      "Abra o botão **Mapa** (ou tecla M) e escolha **Teia**: as [[feiras]] do mundo aparecem ligadas por terra, rio e mar. Ligações grossas levam mais mercadoria; anéis de prata e ouro marcam os [[centros-comerciais|centros comerciais]], que cobram [[pedagio|pedágio]] de quem passa. Clique numa feira para ver o que passa por ela.\n\nQuando o reino tiver **duas feiras** (uma cidade a mais de 250 km das outras sedes, ou com Mercado a mais de 100 km), crie na aba **Rotas** do [[livro-de-contas|Livro de Contas]] uma [[rotas-da-coroa|Rota da Coroa]]: leve a sobra de uma feira para a outra. O [[frete]] é barato perto e caro longe.\n\nNo menu **Construir**, a caixa **Usar estoque nacional** busca material em outras feiras com frete enorme: use só quando a obra for urgente.",
    entry: "teia-de-comercio",
  },
  {
    id: "pesquisa",
    title: "Escolha uma pesquisa",
    lead: "A árvore de Ideias e o bônus de difusão.",
    body:
      "Abra a [[pesquisa|Pesquisa]] e escolha uma Ideia disponível. Os pontos vêm dos letrados e da [[instrucao|Instrução]]. Ideias que já chegam pelos vizinhos (frentes brilhantes) ficam até ~75% mais baratas: o [[difusao|bônus de difusão]].\n\nBoas primeiras escolhas: Cerâmica e Tecelagem (crescimento e lealdade), Cobre (o primeiro metal) e Calendário.",
    entry: "pesquisa",
  },
  {
    id: "explorar",
    title: "Explore o mar de nuvens",
    lead: "Construa um Explorador e descubra os vizinhos.",
    body:
      "O mundo fora do seu reino está sob o [[nevoa|mar de nuvens]]. Na janela da cidade, construa um [[explorador|Explorador]]: ele enxerga longe. Selecione-o, clique num destino e confirme.\n\nObserve a [[desgaste|barra de desgaste]]: longe de cidades ela fica vermelha e o explorador perde homens. Volte antes que ele se acabe.",
    entry: "explorador",
  },
  {
    id: "expandir",
    title: "Funde uma aldeia nova",
    lead: "O Colono e a ação Colonizar.",
    body:
      "Um [[colono|Colono]] tira gente da cidade e come bastante comida por mês: veja o custo antes de construir. Leve-o a uma terra fértil e livre e use **Colonizar**. O ícone acima dele mostra **terra** ou **mar** (se a aldeia terá costa).\n\nCom o colono selecionado, o mapa mostra **círculos vermelhos de 100 km** em volta de todas as cidades: dentro deles não se funda. Também não se funda a menos de ~10 km de uma jazida nem em terra de outro reino. O quadro **Prévia da fundação** mostra o território da aldeia nova e avisa se alguma cidade sua perde terra ou jazida.\n\nMais aldeias = mais comida, mais [[lotes]] e mais [[suprimento]] para o exército.",
    entry: "colono",
  },
  {
    id: "exercito",
    title: "Erga um exército",
    lead: "Unidades, suprimento e desgaste.",
    body:
      "Construa unidades na janela da cidade: numa Aldeia, [[guerreiros|Guerreiros da Tribo]]; com uma Vila, [[lanceiros|Lanceiros]] e [[arqueiros|Arqueiros]]. Unidades prontas formam um [[exercito|exército]], que aparece no [[painel-unidades|painel de unidades]] (canto superior direito). Clique nele para selecioná-lo; o **botão direito** no mapa, um novo clique nele, o **✕** ou **Esc** o soltam ([[desselecionar|veja como]]).\n\nCada cidade sustenta poucas unidades: acima do [[suprimento|limite]] a barra fica amarela, e muito acima, vermelha. Espalhe os exércitos entre cidades e mantenha o setor **exército** do Orçamento verde.",
    entry: "unidades",
  },
  {
    id: "barco",
    title: "Construa um barco",
    lead: "Porto, Estaleiro e o primeiro navio.",
    body:
      "Pesquise **Barco a Remo** e abra a janela de uma cidade na costa (ou num rio que desce ao mar). Construa um [[barco-remo|Barco a Remo]]: ele explora a costa e já leva um explorador ou um colono, mas **só navega pela costa**: com ele, a frota inteira fica presa à costa.\n\nPara navios maiores construa um [[estaleiro|Estaleiro]] num lote e pesquise **Galé** e **Vela**. Lembre: a [[marinha]] se paga em madeira todo mês.",
    entry: "marinha",
  },
  {
    id: "carregar",
    title: "Carregue a frota",
    lead: "Estoque a bordo para abastecer do outro lado.",
    body:
      "Com a [[frota]] atracada na cidade, abra o cartão dela e **carregue** bens do celeiro: grão para comer, armas para lutar. [[barca-carga|Barcas de Carga]] e [[nau-vela|Naus]] levam mais.\n\nEsse [[estoque-frota|estoque]] abastece hostes a até ~40 km da frota. Fique de olho no ícone de suprimento sobre ela: vermelho é crítico.",
    entry: "estoque-frota",
  },
  {
    id: "embarcar",
    title: "Embarque a hoste",
    lead: "Sobem X · ficam Y.",
    body:
      "Marche a hoste até a costa, a até ~30 km da frota, e clique em **Embarcar**. O botão mostra quantos homens **sobem** e quantos **ficam**: só cabe o que a capacidade de transporte da frota aguenta.\n\nColonos e exploradores também embarcam. Veja [[embarcar|Embarcar e desembarcar]].",
    entry: "embarcar",
  },
  {
    id: "travessia",
    title: "Atravesse o mar",
    lead: "Costa é segura, alto mar desgasta.",
    body:
      "Selecione a frota e clique no destino: a rota mostra os trechos de costa e de alto mar. Em alto mar o [[desgaste-mar|desgaste]] é rápido, e no vermelho navios [[afundar|afundam]] com quem está a bordo. Prefira saltar de costa em costa.\n\nNão entre na [[zona-maritima|zona marítima]] de outro reino sem guerra, aliança ou [[portos-compartilhados|portos compartilhados]]. Chegando, clique em **Desembarcar** num ponto da costa. Para [[reparo|reparar o casco]], volte a um porto amigo com a barra verde.",
    entry: "desgaste-mar",
  },
  {
    id: "vizinhos",
    title: "Faça amigos (e rivais)",
    lead: "Relações, tratados e alianças.",
    body:
      "Clique no território de um reino vizinho para abrir o [[cartao-diplomatico|cartão diplomático]], o cartão único daquele reino. Use **Melhorar relações** e depois proponha [[compartilhar-mapas|compartilhar mapas]] ou [[fronteiras-abertas|fronteiras abertas]]; quem navega quer [[portos-compartilhados|portos compartilhados]].\n\nUma [[alianca|aliança]] vale ouro: o aliado é chamado para as suas guerras, defensivas **e ofensivas**, mas precisa aceitar. Recusar custa relação, dos dois lados.\n\nO [[painel-diplomacia|painel de diplomacia]], sob o de unidades, resume guerras, pactos, tratados e relações que estão mudando.",
    entry: "diplomacia",
  },
  {
    id: "guerra",
    title: "A primeira guerra",
    lead: "Declarar, marchar, cercar.",
    body:
      "Declare [[guerra]] pelo cartão diplomático. Seus aliados são chamados. Marche até o inimigo: a rota mostra os trechos de desgaste. Nas [[batalhas]], decida entre **Comprometer reservas** ou **Recuar**. Tome cidades com [[cerco|cercos]]: na guerra só se conquistam **cidades**, e a que cai fica ocupada com todo o seu território; na paz, **Ceder o ocupado** a torna sua.\n\nO cansaço de guerra pesa na lealdade: não lute para sempre.",
    entry: "guerra",
  },
  {
    id: "revolta",
    title: "Segure as cidades distantes",
    lead: "% de revolta, guarnição, governador e alívio.",
    body:
      "Cada cidade tem uma **% de [[lealdade|revolta]]**: longe da capital, de outra cultura ou num reino grande demais ela sobe. A placa ganha uma **tocha amarela** (risco, 55%) e depois **vermelha** (75%): 5 anos no vermelho e a cidade [[levante|se levanta]] numa Guerra de Independência, levando as vizinhas inquietas.\n\nAbra a cidade e veja a faixa **Revolta**: todos os motivos com o peso de cada um. Para acalmar: deixe uma [[guarnicao|guarnição]] parada nela, ligue o [[alivio-de-imposto|alívio de imposto]], construa uma [[casa-do-governador|Casa do Governador]] numa Vila da região, suba a **Corte** no Orçamento e ligue a cidade à capital com uma [[rotas-da-coroa|Rota da Coroa]]. O [[mapa-revolta|mapa Revolta]] (tecla M) mostra o reino inteiro de verde a vermelho.",
    entry: "mapa-revolta",
  },
  {
    id: "eventos",
    title: "Decisões e ranking",
    lead: "Eventos que pausam e a sua posição entre as potências.",
    body:
      "[[eventos|Eventos de decisão]] pausam o jogo e abrem um modal: passe o mouse em cada escolha para ver o efeito. Avisos chegam como balões à direita do cartão do reino.\n\nNo [[ranking]], mire o **ouro** (top 10). E lembre: em 4000 anos vem o [[silencio|Silêncio]]. Boa Era do Lume!",
    entry: "ranking",
  },
];
