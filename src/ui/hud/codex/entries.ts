/**
 * The Enciclopédia (M5, GDD §6c "Tooltips em tudo" + "Enciclopédia").
 * Golden rule (GDD): every game update updates this file and the Tutorial.
 *
 * Body text: paragraphs split by blank lines; [[id]] or [[id|rótulo]] become nested
 * tooltips (<Term>); **negrito**. `summary` is what a tooltip shows (defaults to the
 * first paragraph). Ids are lowercase slugs; aliases let other owners use natural words.
 *
 * Pure data + lookups: safe to import anywhere (no window, no three.js).
 */
import { BUILDINGS_UI, GOODS_UI, KIND_LABEL } from "@/ui/hud/economy/meta";
import { IDEAS, IDEA_KIND_LABEL } from "@/game/sim/ideas/catalog";
import { UNIT_DEFS, type UnitDef } from "@/game/sim/war/units";
import { SHIP_DEFS, SHIP_IDEA, type ShipDef } from "@/game/sim/war/naval";
import { SETTLEMENT_STAGE_LABEL } from "@/game/sim/types";

export type CodexCategory =
  | "inicio"
  | "tempo"
  | "mundo"
  | "magia"
  | "reino"
  | "economia"
  | "bens"
  | "construcoes"
  | "pesquisa"
  | "guerra"
  | "unidades"
  | "marinha"
  | "diplomacia";

export const CATEGORY_ORDER: readonly CodexCategory[] = [
  "inicio",
  "tempo",
  "mundo",
  "magia",
  "reino",
  "economia",
  "bens",
  "construcoes",
  "pesquisa",
  "guerra",
  "unidades",
  "marinha",
  "diplomacia",
];

export const CATEGORY_LABEL: Record<CodexCategory, string> = {
  inicio: "Primeiros passos",
  tempo: "Tempo e interface",
  mundo: "O mundo",
  magia: "Lume e deuses",
  reino: "Reino e dinastia",
  economia: "Economia",
  bens: "Bens",
  construcoes: "Construções",
  pesquisa: "Pesquisa e Ideias",
  guerra: "Guerra",
  unidades: "Unidades e suprimento",
  marinha: "Marinha",
  diplomacia: "Diplomacia",
};

/** Tint of each category (index dots, headings). */
export const CATEGORY_COLOR: Record<CodexCategory, string> = {
  inicio: "#d4a94a",
  tempo: "#8ea8ff",
  mundo: "#7fa35a",
  magia: "#f2c94c",
  reino: "#b0644a",
  economia: "#e0b23c",
  bens: "#c9804a",
  construcoes: "#5d7fa3",
  pesquisa: "#4fd0e8",
  guerra: "#c2381f",
  unidades: "#a04040",
  marinha: "#3f7fb0",
  diplomacia: "#2f7d5b",
};

export interface CodexEntry {
  id: string;
  title: string;
  category: CodexCategory;
  /** One or two sentences for tooltips; defaults to the first paragraph of body. */
  summary?: string;
  body: string;
  aliases?: string[];
  /** Extra entries to list under "Veja também". */
  see?: string[];
}

const HAND: CodexEntry[] = [
  // ---------------- Primeiros passos ----------------
  {
    id: "topkings",
    title: "Bem-vindo à Era do Lume",
    category: "inicio",
    summary: "Você guia uma dinastia de 4000 a.S. até o [[silencio|Silêncio]], no Ano 0.",
    body:
      "TopKings é uma grande estratégia em tempo real sobre a Terra real, pintada como uma maquete iluminada. Você guia uma [[dinastia]] desde um bando de ~800 pessoas em 4000 a.S. até o [[silencio|Silêncio]], no Ano 0, quando o [[lume|Lume]] se apaga.\n\nO tempo corre sozinho e você controla a velocidade no [[astrolabio|Astrolábio]]. Funde [[assentamentos]], faça crescer a [[economia]], pesquise [[pesquisa|Ideias]], construa [[unidades]], negocie [[tratados]] e faça [[guerra]]. Todo número sublinhado tem uma explicação: passe o mouse e espere 3 s para [[tooltips|fixar o tooltip]].\n\nPerdido? Abra a aba **Tutorial** desta Enciclopédia.",
    aliases: ["jogo", "inicio", "começo"],
  },
  {
    id: "tooltips",
    title: "Tooltips em camadas",
    category: "inicio",
    summary: "Passe o mouse em qualquer número ou termo; depois de 3 s o tooltip trava e aceita o mouse.",
    body:
      "Quase tudo na tela explica a si mesmo. Passe o mouse e um pequeno fólio aparece. Um anel dourado se completa em **3 segundos**: aí o tooltip **trava** e você pode levar o mouse para dentro dele.\n\nPalavras sublinhadas dentro de um tooltip abrem **outro** tooltip por cima, até **3 abertos**. Clique no título ou num termo para abrir o verbete inteiro aqui na Enciclopédia. Esc fecha.",
    aliases: ["tooltip", "dica"],
  },
  {
    id: "enciclopedia",
    title: "Enciclopédia",
    category: "inicio",
    body:
      "Este livro. Tem busca, categorias e uma aba de **Tutorial** com os passos da primeira hora. Abra pelo botão da barra abaixo do [[cartao-reino|cartão do reino]] ou clicando no título de qualquer tooltip. Regra de ouro do jogo: toda atualização atualiza a Enciclopédia.",
  },
  {
    id: "criar-civilizacao",
    title: "Criar civilização",
    category: "inicio",
    summary: "Na tela inicial: bandeira, cor, nome do reino, Casa, cultura e lugar de início, escolhido ou sorteado.",
    body:
      "Na tela inicial, **Criar civilização** abre uma carta iluminada. Nas abas do arauto você monta a [[bandeiras|bandeira]]: **Campo** (divisão e cores), **Símbolo** (busca entre 630 símbolos, cor e quantidade), **Peças** (peça honrosa e borda) e **Brasão** (escudo, coroa, louros). **Sortear** usa o mesmo gerador do jogo. Até ~1500 a.S. a bandeira é levada como estandarte totêmico.\n\nNa aba **Reino**: a **cor do reino**, o **nome do reino**, o nome da **Casa** da [[dinastia]], o da **cultura e língua** ([[nomes]]) e o **lugar de início**, escolhido no mapa ou sorteado. **Fundar** começa o mundo com o seu povo; tudo fica salvo no jogo e continua determinístico ([[seed]]).",
    aliases: ["criar civilização", "nova civilização", "civilização personalizada", "editor de bandeira"],
  },
  {
    id: "legado",
    title: "Legado",
    category: "inicio",
    body:
      "A pontuação da sua [[dinastia]] ao fim da Era: povos governados por ano, Ideias inventadas primeiro (+300), cidades fundadas (+50, ×3 se existirem no fim), civilizações-filhas (+200 e 5% do legado delas) e Ambições cumpridas. O placar final lê *Sangue, Terra, Filhas, Memória e Fratura Resistida*.",
  },

  // ---------------- Tempo e interface ----------------
  {
    id: "astrolabio",
    title: "Astrolábio",
    category: "tempo",
    summary: "O relógio do jogo, no canto inferior direito: pausa e cinco velocidades (as luas).",
    body:
      "O Astrolábio controla o tempo. O centro pausa (vira um eclipse); o **arco das cinco luas** escolhe a velocidade: 1 dia/s, 1 semana/s, 1 mês/s, 1 estação/s e 1 ano/s. O anel mostra as estações e o ritmo real da simulação.\n\nTeclado: Espaço pausa, 1–5 escolhe a lua, +/− acelera ou freia. Ordens funcionam com o jogo pausado.\n\n**Só surpresas pausam o tempo:** janelas que abrem **sozinhas** por causa de um acontecimento (uma carta de tratado, uma decisão, um cartão do Lume, o Silêncio, a tela **Escolha seu povo**) pausam o mundo, e ele só volta a correr depois que você responde (o Espaço avisa em vez de despausar e nunca aperta o botão em foco). Janelas que **você** abre (cidade, diplomacia, Livro de Contas, pesquisa, frota, batalha, cerco) **não pausam**: o tempo segue correndo. Toque longo (ou clique direito) abre as [[leis-do-tempo|Leis do Tempo]].",
    aliases: ["tempo", "velocidade", "pausa", "luas"],
  },
  {
    id: "leis-do-tempo",
    title: "Leis do Tempo",
    category: "tempo",
    summary: "Regras que pausam, freiam ou só avisam quando algo importante acontece.",
    body:
      "Cada tipo de acontecimento tem uma lei: **Pausar**, **Frear** (cai para a 2ª lua), **Avisar** ou **Silenciar**. Decisões da dinastia e [[eventos|eventos de decisão]] sempre pausam. Guerras declaradas, batalhas, cercos que caem e revoltas pausam por padrão. Ajuste no menu (Ajustes → Leis).",
  },
  {
    id: "avisos",
    title: "Avisos",
    category: "tempo",
    body:
      "Medalhões em fileira na linha dos botões do reino (abaixo do [[cartao-reino|cartão do reino]]), do fim deles até perto dos painéis da direita: cabem tantos quanto a largura da tela permite, e o resto espera na etiqueta **+N avisos**. Passe o mouse num medalhão para ler o aviso. Clique para abrir o modal de decisão ou voar até o lugar. **Clique direito dispensa** o balão (um balão com ×2 ou mais leva junto todas as notícias que reuniu); no toque, arraste-o para o lado. Avisos são só notícias: as decisões que pedem resposta (como uma oferta de paz) chegam numa janela própria e nunca somem assim. Tudo fica registrado na [[cronica|Crônica]].",
  },
  {
    id: "cronica",
    title: "Crônica",
    category: "tempo",
    body:
      "O livro de história do mundo: nascimentos de povos, guerras, Ideias, fomes, prodígios. Cada frase é escrita a partir das causas reais da simulação. Tecla C.",
  },
  {
    id: "modos-de-mapa",
    title: "Modos de mapa",
    category: "tempo",
    body:
      "Tecla M troca a leitura do mapa: Político, Culturas, Fé, [[recursos|Recursos]], [[feiras|Feiras]], [[teia-de-comercio|Teia]], Prosperidade, Instrução e [[mapa-revolta|Revolta]]. Cada modo pinta a maquete com outra informação. No modo **Feiras**, um clique na região de uma feira abre o estoque dela. A **Teia** mostra as ligações entre as feiras, os centros comerciais e as suas [[rotas-da-coroa|Rotas da Coroa]]; ela só aparece nesse modo. A **Revolta** pinta o território de cada cidade de verde (calma) a vermelho (perto do levante).\n\n**Só o que você pode ver:** notícias de lugares ainda sob as nuvens, ou de povos que você ainda não conheceu, **não viram aviso** (nem som). O que envolve o seu povo sempre chega, e fenômenos do céu e das eras (Lacuna, Minguante, eclipses) são vistos por todos.",
    aliases: ["modo de mapa", "mapa"],
  },
  {
    id: "cartao-reino",
    title: "Cartão do reino",
    category: "tempo",
    body:
      "No canto superior esquerdo: bandeira, nome, estágio e sua posição no [[ranking]] com moldura de ouro, prata ou bronze. Logo abaixo fica a barra de botões: [[lume|Lume]], [[pesquisa|Pesquisa]], [[livro-de-contas|Livro de Contas]], [[diplomacia|Diplomacia]], [[ranking|Ranking]] e Enciclopédia.",
  },
  {
    id: "painel-unidades",
    title: "Painel de unidades",
    category: "tempo",
    body:
      "No canto superior direito: todos os seus [[exercito|exércitos]] e [[unidades]] numa lista rolável, cada um com a [[desgaste|barra de desgaste]]. Arraste para criar **grupos** com ícone e cor. Clique para selecionar e voar até eles; para soltar, veja [[desselecionar|Selecionar e desselecionar]].",
  },
  {
    id: "painel-diplomacia",
    title: "Painel de diplomacia",
    category: "diplomacia",
    summary: "Tudo o que está em andamento com outros povos, sob o painel de unidades.",
    body:
      "No canto superior direito, logo abaixo do [[painel-unidades|painel de unidades]]: tudo o que está em andamento com outros povos, em quatro grupos. **Guerras**: contra quem e o placar do nosso lado (e propostas de paz à espera). **Pactos**: [[alianca|aliança]], [[fronteiras-abertas|fronteiras abertas]], [[portos-compartilhados|portos]] e [[compartilhar-mapas|mapas]]; não têm prazo, valem até alguém romper. **Tratados**: os [[tratados-comerciais|tratados comerciais]] com o bem, se importamos ou exportamos, a quantidade por mês e os meses cumpridos. **Relações**: o enviado de **Melhorar relações**, cartas à espera de resposta e as [[relacoes|relações]] que estão mudando. Cada linha traz a relação atual; ▲ ou ▼ mostram para onde ela andou nos últimos meses. Linhas que pulsam esperam a sua resposta. Clique numa linha para abrir o [[cartao-diplomatico|cartão diplomático]] e voar até o reino. A seta ▴ recolhe o painel (em telas baixas ele começa recolhido).",
    aliases: ["painel diplomático"],
  },
  {
    id: "camera",
    title: "Câmera e zoom",
    category: "tempo",
    body:
      "Arraste para mover, roda do mouse para o zoom. Cidades e construções têm tamanho fixo no mundo; só a vegetação muda com o zoom. Clicar num aviso, numa unidade ou num reino faz a câmera voar até lá. O que um clique no mapa abre está em [[clicar-no-mapa|Clicar no mapa]].",
  },
  {
    id: "clicar-no-mapa",
    title: "Clicar no mapa",
    category: "tempo",
    summary: "Na cidade abre a janela da cidade; no território, o cartão do reino. Uma janela por vez.",
    body:
      "Um clique no mapa abre **uma** janela só.\n\n• **Na sua cidade** (ou bem perto dela): a **janela da cidade**, com lotes, celeiro, construir unidades e foco.\n\n• **No seu território**, longe das cidades: o **cartão do seu reino**, com a lista de cidades, exércitos e vizinhos. Clicar numa cidade dessa lista, ou em **Construir unidades**, abre a janela da cidade.\n\n• **Num reino estrangeiro** (no território ou numa cidade dele): o [[cartao-diplomatico|cartão diplomático]], com capital, povo, terras, relação, tratados e guerra.\n\n• **No modo de mapa Feiras**, na região colorida de uma feira (longe das cidades): o **cartão da feira**, aberto no **Estoque** dela. Veja [[feiras]].\n\n• **No mar ou em terra de ninguém**: fecha o que estiver aberto.\n\nCom uma unidade ou frota selecionada, o clique é uma ordem (destino), não abre janelas. Esc fecha. Botão direito solta a unidade: veja [[desselecionar|Selecionar e desselecionar]].",
    aliases: ["clique no mapa", "clicar na cidade", "janela da cidade", "cartão do reino"],
  },
  {
    id: "desselecionar",
    title: "Selecionar e desselecionar",
    category: "tempo",
    summary: "Clique numa unidade para selecioná-la; botão direito no mapa, o ✕ ou Esc a soltam; um novo clique nela cancela o destino.",
    body:
      "Clique numa unidade sua (no mapa ou no [[painel-unidades|painel de unidades]]) para selecioná-la. Embaixo, à esquerda, aparecem a faixa da unidade, o painel com posturas e [[unidades]] e a barra de ordens (**Mover**, **Acampar**, **OK**).\n\nPara **soltar** a unidade, use qualquer um:\n\n• **Botão direito** em qualquer ponto do mapa. Se uma escolha estiver armada (destino do **Mover**, alvo do **Seguir**, colonos, Prodígio, alvo de uma frota), o primeiro clique direito só a cancela; o segundo solta a unidade.\n\n• No celular, **toque de novo** na unidade selecionada quando ela não tem destino.\n\n• O **✕** na faixa da unidade (Desselecionar).\n\n• **Esc**.\n\nO botão direito também solta uma [[frota]] selecionada. Arrastar com o botão direito continua movendo a câmera.\n\n**Cancelar o destino:** clicar de novo na unidade selecionada (hoste ou frota) cancela o destino dela: primeiro a rota em prévia; se ela já está a caminho, ela para onde está. A unidade continua selecionada.",
    aliases: ["desselecionar", "soltar unidade", "botão direito", "selecionar", "cancelar destino", "parar"],
  },
  {
    id: "salvar",
    title: "Salvar e continuar",
    category: "tempo",
    body:
      "O jogo salva sozinho no navegador. Trocar de aba ou sair pausa e salva. Cada mundo novo recebe uma [[seed]] própria.",
  },
  {
    id: "seed",
    title: "Seed do mundo",
    category: "tempo",
    body:
      "Um código de 8 dígitos hexadecimais que define todo o mundo: povos, jazidas, nomes, bandeiras e o acaso. Mesma seed e mesmas ordens geram a mesma história. Cada mundo novo sorteia uma seed nova; dá para compartilhar.",
  },

  // ---------------- O mundo ----------------
  {
    id: "iomar",
    title: "Iomar",
    category: "mundo",
    body:
      "Antes do tempo só existia a Iomar, um mar de tinta viva e sem forma que sonhava. Um gesto, a Primeira Linha, separou a água do céu; o mundo é o que secou dessa tinta. O que ainda está molhado é o [[lume|Lume]].",
  },
  {
    id: "ermos",
    title: "Ermos",
    category: "mundo",
    body:
      "As regiões mais selvagens do mundo: grandes florestas tropicais, taiga e o [[saara-verde|Saara Verde]]. Difíceis de colonizar, cheias de [[rascunhos|Rascunhos]].\n\n**Não se funda cidade num Ermo.** Na selva e na taiga, só a várzea dos grandes rios fica fora do Ermo. No **deserto**, a faixa de uns **70 km** de cada lado de um rio (como o vale do Nilo) também fica fora: ali um [[colono]] pode fundar. A dica do cursor e o aviso dos colonos dizem quando a terra é de um Ermo.",
  },
  {
    id: "rascunhos",
    title: "Rascunhos",
    category: "mundo",
    summary: "Criaturas que a Iomar esboçou e nunca terminou; bloqueiam a colonização.",
    body:
      "Criaturas que a [[iomar|Iomar]] esboçou e nunca terminou, iluminuras que fugiram da margem: Serpe-Abissal, Colosso de Basalto, Vurme Ígneo, Lobos-Tormenta, Ilhamar. Atacam caravanas e bloqueiam a colonização. Podem ser mortos (dá [[legado|Legado]], mas a região perde Lume), domados ou deixados em paz.\n\n**Guarda:** ninguém funda cidade a menos de **260 km** de um Rascunho. A exceção é a margem de um **grande rio**: a mais de **120 km** do Rascunho, ela fica fora da guarda. Se um [[colono]] for recusado pela guarda, o aviso e a dica do cursor dizem qual Rascunho e a que distância ele está.",
  },
  {
    id: "saara-verde",
    title: "Saara Verde",
    category: "mundo",
    body:
      "Entre ~3500 e 2500 a.S. o Norte da África seca. A seca anda junto com o [[lume|Lume]] e muda as jazidas e as terras férteis da região. O prodígio Chuva no Deserto atrasa a seca, a um custo altíssimo.",
  },
  {
    id: "estagios",
    title: "Estágios de um povo",
    category: "mundo",
    summary: "Bando → Tribo → Chefia → Reino → Império.",
    body:
      "Todo povo passa por estágios: **Bando**, **Tribo** (uma aldeia fixa e 2 mil+ pessoas), **Chefia** (**30 mil pessoas** e um líder com prestígio), **Reino** (**110 mil pessoas**, capital Vila de 5 mil+ e escrita) e **Império** (1 milhão de pessoas e 2+ culturas ou 3+ reinos súditos). O estágio libera mais [[lotes]] e títulos de Estado.\n\n**O que conta é a população total:** a gente das cidades **e** do campo, o número **Gente** da ficha do povo. Não importa quantas cidades você tem: um reino de poucas cidades grandes e campos férteis sobe tão bem quanto um de muitas aldeias. **Caindo de estágio:** um Reino ou uma Chefia só volta um estágio se passar **25 anos seguidos abaixo de 70%** do seu limite (77 mil para Reino, 21 mil para Chefia): uma década ruim não desfaz um reino.\n\n**Reinos do início:** o mundo começa com quatro reinos já assentados nos berços antigos (Grécia, Egito, Mesopotâmia e Pérsia), cada um com a capital e três aldeias; o resto do mundo são bandos. O seu povo também começa como **Reino**, com capital e três aldeias. Esses reinos de origem nascem com bem menos gente que o limite de Reino: por isso só voltam a Chefia se ficarem com uma única cidade.",
    aliases: ["estágio", "bando", "tribo", "chefia", "império"],
  },
  {
    id: "nascimentos",
    title: "Como nascem os povos",
    category: "mundo",
    body:
      "Dez formas de nascer: êxodo de um bando superpovoado, união tribal, [[levante]] (guerra de independência), federação contra um hegemon, casamento e união pessoal, independência concedida a colônias, guerra civil de sucessão, colapso em sucessoras, conquista da estepe e senhor da guerra. Mais os nascimentos mágicos (Revolta do Profeta, União por Mandato, Cisma, Crepúsculo de um Nume). E [[povos-que-chegam|povos novos chegam]] o tempo todo.",
  },
  {
    id: "povos-que-chegam",
    title: "Povos que chegam",
    category: "mundo",
    body:
      "Durante toda a Era novos bandos surgem nas terras livres perto das fronteiras e procuram onde se assentar. Ou entram no seu reino pela borda, trazendo uma minoria cultural (e pressão por [[lealdade|revolta]]), ou fundam um povo novo vizinho. No Ano 0 param de surgir.",
  },
  {
    id: "culturas",
    title: "Culturas e línguas",
    category: "mundo",
    body:
      "Cada povo tem cultura, língua com fonologia própria, nomes e [[bandeiras|bandeira]]. A cultura anda devagar (~1 célula a cada 5 anos); onde a coroa e a cultura não batem, a terra é instável. Distância cultural reduz a [[lealdade]].",
  },
  {
    id: "bandeiras",
    title: "Bandeiras",
    category: "mundo",
    body:
      "Cada reino tem bandeira hereditária: divisões, ordinários, bordas, brasões e 630 símbolos (animais, plantas, astros, ferramentas, armas, arquitetura, formas). Você pode desenhar a sua em [[criar-civilizacao|Criar civilização]]. Rebeldes invertem as cores; uniões esquartejam; colônias levam a mãe no cantão.",
  },
  {
    id: "nomes",
    title: "Nomes e títulos",
    category: "mundo",
    summary: "Cada povo nomeia suas colônias na própria língua; os títulos mudam com a época.",
    body:
      "As colônias ganham nome da língua do povo que as funda: uma variação do nome da mãe, uma palavra nova, ou um nome do lugar (Porto, Foz, Alto, da Serra, do Rio, do Norte…). \"Nova\" só aparece em colônias distantes, além-mar.\n\nO título do Estado depende de como ele nasceu, do seu [[estagios|estágio]] e da época: no começo só há Reinos, Ligas, Chefias, Senhorios, Clãs, Conselhos e Confederações; a partir de 3500 a.S. surgem Principados, Condados, Domínios, Altos Reinos e Repúblicas; a partir de 2900 a.S., Grão-Ducados e Grandes Repúblicas.",
    aliases: ["nome", "títulos", "titulo", "colônias", "toponímia"],
  },
  {
    id: "placas",
    title: "Placas de cidade",
    category: "mundo",
    summary: "Nome, bandeira e população sobre cada cidade; cor pela relação com você.",
    body:
      "Sobre as cidades conhecidas aparece uma placa com a [[bandeiras|bandeira]], o nome e a população (uma coroa marca as capitais). Pergaminho: neutra. Filete dourado: sua. **Azul**: de um [[alianca|aliado]]. **Vermelha** e pulsando: de quem está em [[guerra]] com você. As placas têm tamanho fixo na tela e só aparecem em terra já revelada pela [[nevoa|névoa]].\n\nUma **barra vermelha ⚔** marca a cidade em [[cerco]]. Um **ícone de tocha** marca a [[lealdade|revolta]]: **amarelo** a partir de 55% (risco), **vermelho pulsando** a partir de 75% (levante iminente) e uma **bandeira rebelde** escura na cidade já levantada. Passe o mouse no ícone para ver a % e os maiores motivos. No [[mapa-revolta|mapa Revolta]] toda placa mostra a sua %.",
    aliases: ["placa", "placas de cidade", "nameplates"],
  },
  {
    id: "nevoa",
    title: "Mar de nuvens (névoa)",
    category: "mundo",
    summary: "O que ninguém do seu reino viu fica coberto de nuvens.",
    body:
      "O mundo que você ainda não conhece fica sob um mar de nuvens. Suas [[unidades]] revelam o terreno em volta; o [[explorador|Explorador]] enxerga muito mais longe. Um [[tratados|tratado]] ou uma guerra com um reino revela todo o território dele, e o tratado de [[compartilhar-mapas|compartilhar mapas]] troca o que cada um conhece: as terras que o parceiro já descobriu se abrem para você, em blocos de ~150 km.\n\nA IA também tem o seu mapa: cada povo conhece só o que suas cidades, unidades e exploradores viram, e só coloniza terra que conhece.\n\nAo nascer, seu povo já conhece os reinos e bandos que enxerga em volta de casa. Bandos errantes, que não têm território, são descobertos quando suas unidades os veem ou quando passam perto das suas terras.\n\nReinos não descobertos não aparecem nas listas; no [[ranking]] surgem como \"?\" e \"Desconhecida\".",
    aliases: ["névoa", "nuvens", "descoberto"],
  },

  // ---------------- Lume e deuses ----------------
  {
    id: "lume",
    title: "Lume",
    category: "magia",
    summary: "A tinta da criação que ainda está molhada: a magia, vista como folha de ouro no mapa.",
    body:
      "O Lume é a parte da [[iomar|Iomar]] que ainda não secou: uma luz líquida que aparece como folha de ouro na maquete. Brota das [[nascentes|Nascentes]] e corre pelos [[veios|Veios]]. É o recurso da magia: paga [[prodigios|Prodígios]] e algumas Ideias (as escolas de magia).\n\nO Lume tem preço: Nascentes se esgotam, magia demais borra fronteiras, e quanto mais o mundo se povoa menos Lume há no total (o Refluxo). No Ano 0, no [[silencio|Silêncio]], ele se apaga.",
    aliases: ["magia"],
  },
  {
    id: "nascentes",
    title: "Nascentes",
    category: "magia",
    summary: "Fontes de Lume em lugares reais da Terra: vulcões, confluências, picos, fendas, auroras e crateras.",
    body:
      "Lugares onde o [[lume|Lume]] brota: **Fornalha** (vulcões; fogo e forja), **Encontro** (confluência de grandes rios; fertilidade), **Agulha** (grandes picos; céu e visão), **Fenda** (rifts; profecia), **Véu** (auroras acima de ~60°; pulsa no inverno) e **Cicatriz** (crateras de impacto; o Lume Forasteiro).\n\nUm povo que cultua uma Nascente por gerações faz nascer um [[numes|Nume]]. [[prodigios|Prodígios]] só funcionam ao alcance de uma Nascente ou Veio seus.",
    aliases: ["nascente", "fornalha", "encontro", "agulha", "fenda", "véu"],
  },
  {
    id: "veios",
    title: "Veios",
    category: "magia",
    body:
      "Correntes de [[lume|Lume]] que ligam as [[nascentes|Nascentes]] ao longo de rios e falhas. São as estradas mágicas da Era: influência e exércitos andam mais rápido sobre eles.",
    aliases: ["veio"],
  },
  {
    id: "cicatrizes",
    title: "Cicatrizes",
    category: "magia",
    body:
      "Crateras de impacto reais. Guardam o **Lume Forasteiro**, que veio de fora: poderoso, mas marca a linhagem como *Manchada* (visões de algo lá fora). Depois do [[silencio|Silêncio]], só as Cicatrizes e os Relicários continuam brilhando.",
    aliases: ["cicatriz", "lume forasteiro", "manchado"],
  },
  {
    id: "numes",
    title: "Numes",
    category: "magia",
    summary: "Deuses que nascem quando um povo cultua uma Nascente por gerações.",
    body:
      "Quando um povo cultua uma [[nascentes|Nascente]] por gerações, o [[lume|Lume]] se coagula num deus: um Nume, com nome na língua do povo e um epíteto (\"Senhora das Marés\"), e uma constelação no céu noturno. Numes se cindem com a língua, se unem em sincretismo, são rebaixados por conquista ou esquecidos (Nume Apagado). O **vigor** de um Nume é a soma do campo de [[fe|Fé]].\n\nO chefe da dinastia pode se proclamar **Rei-Nume**.",
    aliases: ["nume", "deus", "deuses", "rei-nume"],
  },
  {
    id: "sem-nome",
    title: "Sem-Nome",
    category: "magia",
    body:
      "Correntes da [[iomar|Iomar]] que ninguém cultua: terremotos, marés e tempestades. Não se rezam a eles; só se apaziguam.",
  },
  {
    id: "fe",
    title: "Fé",
    category: "magia",
    body:
      "O campo de culto dos [[numes|Numes]]. Atravessa fronteiras, cresce com templos e incenso (o [[bem-incenso|incenso]] vira Fé nos templos) e paga, junto com o Lume, os [[prodigios|Prodígios]]. Heresias viram motivo de guerra.",
    aliases: ["fé", "culto", "religião"],
  },
  {
    id: "prodigios",
    title: "Prodígios",
    category: "magia",
    summary: "Milagres que custam Lume e Fé, com recarga; só ao alcance de uma Nascente ou Veio seu.",
    body:
      "Milagres pagos com [[lume|Lume]] e [[fe|Fé]], com recarga em dias de jogo, só ao alcance de uma [[nascentes|Nascente]] ou [[veios|Veio]] seus:\n\n**Colheita Abençoada** (mais comida; esgota a Nascente local) · **Tormenta** (dispersa frotas; pode virar para a sua costa) · **Tremor** (derruba muralhas num [[cerco]]; fere tudo no raio) · **Profecia** (revela o próximo grande evento) · **Chuva no Deserto** (atrasa o [[saara-verde|Saara]] secar).",
    aliases: ["prodígio", "milagre", "tormenta", "tremor", "profecia"],
  },
  {
    id: "silencio",
    title: "O Silêncio (Ano 0)",
    category: "magia",
    summary: "No Ano 0 o Silente desce, o Lume se apaga e a Era termina.",
    body:
      "A contagem a.S./d.S. (antes/depois do Silêncio) é a contagem regressiva do jogo; as civilizações não a veem, você sim. Em ~1200 a.S. vem o Grande Colapso; em 500 a.S. o Minguante, com a Lacuna engolindo estrelas; em 300 a.S. a Elipse; em 100 a.S. o Século Calado.\n\nNo Ano 0 **o Silente** desce no Marco Zero, onde o [[lume|Lume]] esteve mais concentrado. O ouro descasca, as teocracias perdem o mandato, os [[rascunhos|Rascunhos]] viram Ossadas, e o mapa termina como desenho técnico.",
    aliases: ["silêncio", "silente", "ano 0", "a.s.", "d.s.", "calendário"],
  },

  // ---------------- Reino e dinastia ----------------
  {
    id: "dinastia",
    title: "Dinastia",
    category: "reino",
    body:
      "Você não é um país: é uma linhagem. Começa como os anciãos de um bando e, na cerimônia \"Nasce um povo\", une os clãs numa tribo. Quando o reino se parte, você segue o herdeiro. O jogo só acaba quando a linhagem se extingue.",
    aliases: ["linhagem", "herdeiro"],
  },
  {
    id: "assentamentos",
    title: "Assentamentos",
    category: "reino",
    summary: "Acampamento 200 → Aldeia 1 mil → Vila 5 mil → Cidade 20 mil → Grande Cidade 80 mil.",
    body:
      "Acampamento (200), Aldeia (1 mil), Vila (5 mil), Cidade (20 mil) e Grande Cidade (80 mil). Crescem conforme a comida da área em volta e o [[padrao-de-vida|padrão de vida]]. Cada um tem [[lotes]], um [[celeiro]], uma [[feiras|Feira]] e um limite de [[suprimento]]. Clique numa cidade sua (ou bem perto dela) para abrir a **janela da cidade** com tudo: informações, lotes, camadas, celeiro, construir unidades e foco; clicar no território longe dela abre o cartão do reino ([[clicar-no-mapa|Clicar no mapa]]).",
    aliases: ["cidade", "aldeia", "vila", "assentamento", "janela da cidade"],
  },
  {
    id: "foco",
    title: "Foco da cidade",
    category: "reino",
    body:
      "Cada cidade escolhe um foco: **Crescer**, **Construir** ou **Recrutar**. O foco puxa a população e a mão de obra para aquele lado.",
  },
  {
    id: "lealdade",
    title: "Lealdade",
    category: "reino",
    summary: "Por cidade: a % de revolta é o inverso da lealdade; crítica por 5 anos, a cidade se levanta.",
    body:
      "Cada cidade tem lealdade e o seu inverso, a **% de revolta**. Sobe com a legitimidade do governante, uma [[exercito|hoste]] parada na cidade ([[guarnicao|guarnição]]), a ligação com a capital por rio, Veio ou [[rotas-da-coroa|Rota da Coroa]], o [[alivio-de-imposto|alívio de imposto]] e uma [[casa-do-governador|Casa do Governador]] a até ~200 km (a distância passa a contar dela); cai com a distância da capital além do alcance da coroa (o **orçamento da Corte** aumenta o alcance; no vermelho ele encolhe), a diferença de cultura, o reino grande demais, a **geografia de cidade-estado** (costa recortada, ilha, península ou serra longe da capital, numa região densa do Velho Mundo; costa reta não conta e a ligação por rio, Veio ou Rota da Coroa corta essa força pela metade; não tem nada a ver com o território da cidade ainda não encostar no da capital), o cansaço de guerra, o padrão de vida baixo e os [[impostos]].\n\nCom revolta acima de 75% por 5 anos a cidade [[levante|se levanta]], sem sorteio: nasce uma nação rebelde com uma hoste de 5% a 20% do povo e começa na hora uma **Guerra de Independência**. Cidades vizinhas com revolta alta, a até ~160 km e sem guarnição aderem (a mesma gente dos rebeldes adere mais fácil). Se as hostes rebeldes caem e a coroa retoma as cidades, o levante é esmagado e as cidades ficam calmas por 20 anos; se o levante resiste (paz assinada ou a coroa desiste após 5 anos), as cidades levantadas ficam independentes. Antes disso o mapa mostra um brilho de inquietação.",
    aliases: ["revolta", "secessão"],
  },
  {
    id: "mapa-revolta",
    title: "Mapa da Revolta",
    category: "reino",
    summary: "Modo de mapa: cada cidade pintada de verde (calma) a vermelho (perto do levante); ícones amarelo e vermelho nas placas.",
    body:
      "No modo de mapa **Revolta** (botão Mapa ou tecla M) o [[territorio-cidade|território]] de cada cidade é pintado pela sua % de [[lealdade|revolta]]: **verde** é tranquila (quanto mais verde, mais calma), **ocre** é risco e **vermelho** é levante perto (quanto mais vermelho, mais perto). Cidades a ponto de se levantar brilham como brasa; cidades **levantadas** (em Guerra de Independência) aparecem riscadas de carmim. Cada placa de cidade mostra a sua %, e uma legenda acima do botão Mapa conta as suas cidades em risco e leva à mais inquieta.\n\nEm qualquer modo, a placa da cidade ganha um **ícone de tocha**: **amarelo** a partir de 55% de revolta (risco) e **vermelho pulsando** a partir de 75% (levante iminente: 5 anos assim e a cidade se levanta). Passe o mouse no ícone para ver a % e os dois maiores motivos; abra a cidade para ver **todos os motivos com o peso de cada um**, ligar o **alívio de imposto** e ver guarnição, [[casa-do-governador|Casa do Governador]], Orçamento da Corte e ligação com a capital.\n\nVocê recebe um aviso quando uma cidade sua entra no amarelo e outro quando entra no vermelho, além dos avisos do levante (quem se levantou, quem aderiu e por quê, o tamanho da hoste rebelde), do levante esmagado (as cidades voltam) e da independência.",
    aliases: ["modo revolta", "mapa de revolta", "mapa revolta"],
    see: ["levante", "guarnicao", "alivio-de-imposto", "casa-do-governador"],
  },
  {
    id: "casa-do-governador",
    title: "Casa do Governador",
    category: "reino",
    summary: "Instituição de Vila ou maior: as cidades a até ~200 km contam a distância a partir dela, não só da capital.",
    body:
      "Uma **Instituição** (nos lotes da cidade, aba Instituição) para Vila ou maior, sem Ideia, de nível único: pedra 80, madeira 40, ferramentas 15 e 150 de obra; gasta um pouco de madeira por mês. Um governador fala pela coroa: a cidade e as vizinhas a até **~200 km** contam a distância de viagem a partir da Casa, quando ela fica mais perto que a capital. Como a distância além do alcance da coroa é o motivo mais comum de [[lealdade|revolta]], uma Casa bem colocada segura uma província inteira longe da capital. A IA também constrói Casas do Governador nas Vilas afastadas.",
    aliases: ["governador", "casa do governador"],
  },
  {
    id: "levante",
    title: "Levante e Guerra de Independência",
    category: "reino",
    summary: "Cidade 5 anos com revolta acima de 75% se levanta: nação rebelde, hoste rebelde e guerra na hora; vizinhas aderem por motivo.",
    body:
      "Uma cidade que passa **5 anos** com [[lealdade|revolta]] acima de 75% (ícone vermelho na placa) **se levanta**. Não há sorteio: o aviso **Levante iminente** chega antes, com o tempo que falta. A capital nunca se levanta.\n\n**O levante:** nasce uma **nação rebelde** com a bandeira dela e uma **hoste rebelde** com **5% a 20% do povo** da cidade (mais gente quanto mais alta a revolta; uma [[guarnicao|guarnição]] na cidade a encolhe). Na hora começa uma **Guerra de Independência** contra o reino; ela ignora tréguas.\n\n**Adesão (por motivo):** cidades vizinhas do mesmo reino **aderem** quando têm revolta de 60% ou mais (50% se forem da mesma gente dos rebeldes), ficam a até **~160 km** de uma cidade levantada (a adesão se encadeia) e **não têm guarnição**. O aviso diz quem se levantou, quem aderiu e **por quê**, e o tamanho da hoste rebelde.\n\n**Fim:** se as hostes rebeldes são destruídas e a coroa **ocupa ou cerca** as cidades levantadas, o levante é **esmagado**: as cidades voltam ao reino e ficam **calmas por 20 anos**. Se o levante resiste (paz assinada, ou a coroa desiste depois de **5 anos** de guerra), ficam independentes **só as cidades levantadas** (a de origem e as que aderiram), com o território delas. Longe de você, sem hostes no mapa, a coroa tenta esmagar o levante uma vez por mês, com chance maior quanto mais gente tiver.\n\n**Como evitar:** [[guarnicao|guarnição]], [[casa-do-governador|Casa do Governador]], [[orcamento|orçamento da Corte]], [[alivio-de-imposto|alívio de imposto]] e [[rotas-da-coroa|Rotas da Coroa]] até a capital. Veja o [[mapa-revolta|mapa Revolta]].",
    aliases: ["levante", "levantes", "guerra de independência", "independência", "rebeldes", "adesão", "nação rebelde"],
  },
  {
    id: "guarnicao",
    title: "Guarnição",
    category: "reino",
    summary: "Uma hoste sua parada na cidade baixa a revolta, impede a adesão a um levante e encolhe a hoste rebelde.",
    body:
      "Uma [[exercito|hoste]] de soldados sua **parada** a até ~22 km de uma cidade sua (sem rota, fora de batalha) com **100 homens ou mais** é a **guarnição** dela; vale **na hora** em que a hoste para, mesmo com o jogo pausado. Só tropa conta: [[colono|colonos]] e [[explorador|exploradores]] não guarnecem. Ela baixa a [[lealdade|revolta]] (mais homens, mais efeito, até um teto), impede que a cidade **adira** a um [[levante]] e, se a própria cidade se levantar, deixa a hoste rebelde menor.\n\nA faixa **Revolta** do cartão da cidade mostra quantos homens guarnecem a cidade. A IA, fora de guerra de verdade, confere todo mês: uma cidade em revolta crítica há 6 meses recebe a hoste ociosa mais próxima (até ~900 km); sem hoste, a própria cidade recruta uma unidade barata se o tesouro aguenta.",
    aliases: ["guarnição", "guarnicao", "guarnecer"],
  },
  {
    id: "alivio-de-imposto",
    title: "Alívio de imposto",
    category: "reino",
    summary: "Por cidade: paga 40% da capitação e do imposto de produção; menos receita, menos revolta.",
    body:
      "No cartão da cidade, na faixa **Revolta**, a chave **Alívio de imposto** vale só para aquela cidade: ela passa a pagar **40%** da capitação e do imposto sobre produção, perde o peso de imposto pesado e ganha calma na [[lealdade|revolta]]. É o remédio rápido para uma cidade no amarelo ou no vermelho, enquanto chegam a [[guarnicao|guarnição]] ou a [[casa-do-governador|Casa do Governador]]. Quando a cidade muda de dono, o alívio se desfaz.\n\nA IA liga o alívio numa cidade com revolta de 66% ou mais e desliga quando ela cai para 40%. Veja [[impostos]].",
    aliases: ["alivio de imposto", "alívio", "isenção"],
  },
  {
    id: "autoridade",
    title: "Autoridade",
    category: "reino",
    body: "O capital político da coroa. Gasta-se em decisões, leis e ações da dinastia; cresce com legitimidade e vitórias.",
  },
  {
    id: "mao-de-obra",
    title: "Mão de obra",
    category: "reino",
    body:
      "Gente disponível para obras e para o exército. Construir [[lotes]] e [[unidades]] consome mão de obra; o [[colono|Colono]] tira população direto da cidade.",
    aliases: ["mão de obra", "manpower"],
  },
  {
    id: "camadas",
    title: "Camadas sociais",
    category: "reino",
    summary: "Camponeses, artesãos e letrados, cada um com suas cestas de bens.",
    body:
      "Toda cidade tem três camadas: **camponeses**, **artesãos** e **letrados**. Cada uma compra cestas de sobrevivência, conforto e luxo nas [[feiras|Feiras]], com substituição entre bens. O que conseguem comprar define o [[padrao-de-vida|padrão de vida]]. Os letrados geram [[pesquisa|pontos de pesquisa]].",
    aliases: ["camponeses", "artesãos", "letrados", "camada"],
  },
  {
    id: "padrao-de-vida",
    title: "Padrão de vida",
    category: "reino",
    summary: "De 0 a 10: quanto das suas cestas cada camada consegue comprar.",
    body:
      "Nota de 0 a 10 de quanto cada [[camadas|camada]] consegue comprar das suas cestas. Afeta crescimento, [[lealdade]], [[instrucao|Instrução]] e migração entre cidades. Também conta no [[ranking]].",
    aliases: ["padrão de vida", "prosperidade"],
  },
  {
    id: "instrucao",
    title: "Instrução",
    category: "reino",
    body:
      "Quanto o povo sabe ler e fazer contas. Sobe com Escolas e Academias e com o setor de **educação** do [[orcamento|Orçamento]]. Oficinas avançadas exigem um mínimo; Instrução e letrados geram [[pesquisa|pontos de pesquisa]].",
    aliases: ["instrução", "educação"],
  },
  {
    id: "eventos",
    title: "Eventos de decisão",
    category: "reino",
    summary: "Escolhas com efeitos reais que pausam o jogo quando chegam.",
    body:
      "De tempos em tempos chega um evento com 2 ou 3 escolhas e efeitos reais (Riqueza, lealdade, relações, Fé…). O jogo **pausa** quando ele chega ([[leis-do-tempo|Lei do Tempo]]) e um modal abre no centro. Passe o mouse em cada escolha para ver o efeito antes de decidir.",
    aliases: ["evento", "decisão"],
  },

  // ---------------- Economia ----------------
  {
    id: "economia",
    title: "O Mercado",
    category: "economia",
    summary: "30 bens com preço por oferta e demanda; cidades produzem, camadas compram, o governo tributa.",
    body:
      "A economia é viva: 30 [[bens]] produzidos por [[lotes|construções]] e vendidos nas [[feiras|Feiras]] ao preço da oferta e da demanda. Construções pagam salários, as [[camadas]] compram cestas, mercadores levam bens de onde estão baratos para onde estão caros, e o governo cobra [[impostos]] para o [[tesouro|Tesouro]].\n\nTudo se vê no [[livro-de-contas|Livro de Contas]].",
    aliases: ["mercado"],
  },
  {
    id: "riqueza",
    title: "Riqueza",
    category: "economia",
    summary: "O dinheiro do reino: entra por impostos e sai em soldo, manutenção, obras e corte.",
    body:
      "A moeda do jogo. Entra no [[tesouro|Tesouro]] pelos [[impostos]] e saques; sai em soldo e manutenção das [[unidades]], manutenção das construções, obras, gastos da corte e incentivos. Também paga a construção de unidades.",
    aliases: ["dinheiro", "ouro"],
  },
  {
    id: "tesouro",
    title: "Tesouro Real",
    category: "economia",
    body:
      "O cofre da coroa. Todas as entradas e saídas ficam lançadas no [[orcamento|Orçamento]]. A corte gasta parte da renda (pouco em reinos jovens, mais quando o Tesouro acumula muitos meses de renda). Tesouro no vermelho corta incentivos.",
    aliases: ["cofre"],
  },
  {
    id: "livro-de-contas",
    title: "Livro de Contas do Reino",
    category: "economia",
    body:
      "A janela da economia: Estoque (o reino inteiro, uma das suas [[feiras]] ou uma cidade, na caixa **Mostrar**), Produção (com cadeia), Mercado (preços, oferta × demanda), [[impostos|Impostos]], População e Instrução, [[orcamento|Orçamento]], [[tratados-comerciais|Tratados]] (com a coluna **De → Para**: de qual feira sai e para qual vai) e **Rotas** ([[rotas-da-coroa|Rotas da Coroa]] entre as suas feiras, com o [[frete]] de cada uma). O Orçamento ganhou a linha **Fretes** (rotas e tratados que o reino importa). Tem gráficos de histórico de tudo. Mexeu num imposto ou no orçamento? A receita, a despesa e o saldo do mês viram **previstos** na hora, mesmo com o tempo parado: é o último mês recalculado com as alíquotas novas, até o próximo mês fechar.",
    aliases: ["livro de contas", "ledger"],
  },
  {
    id: "orcamento",
    title: "Orçamento",
    category: "economia",
    summary: "Entradas e saídas do Tesouro, e o nível de gasto de cada setor do Estado.",
    body:
      "Mostra todas as entradas e saídas do [[tesouro|Tesouro]] mês a mês. Desde a M5 tem **controles por setor** (0–100%, padrão 60%):\n\n**Exército** e **marinha**: o soldo e a manutenção custam de 0,4× (0%) a 1,4× (100%); abaixo de 30% → barra [[desgaste|vermelha]] (perdas lentas), abaixo de 50% → amarela, a partir de 50% → verde (o padrão de 60% já é verde). A marinha também multiplica a manutenção em madeira das [[frota|frotas]]. **Construção**: ritmo das obras. **Educação**: [[instrucao|Instrução]] e [[pesquisa]]. **Corte**: gastos da corte e o **alcance da coroa**: no padrão (60%) o alcance é o normal; com 100% ele cresce 30%, com 0% encolhe 30%. Alcance maior quer dizer menos [[lealdade|revolta]] nas cidades longe da capital.",
    aliases: ["orçamento", "setores", "soldo"],
  },
  {
    id: "impostos",
    title: "Impostos",
    category: "economia",
    summary: "Por cabeça, sobre comércio, sobre produção, e uma alíquota por bem (−500% a +500%).",
    body:
      "Três impostos gerais: **por cabeça** (por [[camadas|camada]]), **sobre comércio** e **sobre produção**. E uma **alíquota por bem**, de −500% a +500%: positiva funciona como imposto sobre a venda; negativa é um **incentivo** pago ao produtor (cortado se o [[tesouro|Tesouro]] estiver no vermelho). Impostos altos derrubam a [[lealdade]] (a capitação pesada aparece como motivo de revolta em cada cidade).\n\n**Alívio de imposto:** no cartão da cidade, na faixa **Revolta**, uma chave liga o alívio só para aquela cidade: ela paga **40%** da capitação e do imposto de produção e a revolta cai. Menos receita, menos revolta. A capital não precisa. A IA liga o alívio quando uma cidade passa de 66% de revolta e desliga abaixo de 40%.",
    aliases: ["imposto", "alíquota", "incentivo"],
  },
  {
    id: "feiras",
    title: "Feiras",
    category: "economia",
    summary: "Regiões de mercado ligadas por rios, estradas e costa, cada uma com seus preços.",
    body:
      "Regiões de mercado formadas pela ligação de rios, estradas e costa. Cada Feira tem preço próprio por bem, de oferta e demanda. Mercadores e caravanas movem bens entre Feiras pela diferença de preço, pelo caminho mais barato da [[teia-de-comercio|Teia de Comércio]]; guerras fecham ligações e [[rascunhos|Rascunhos]] atacam caravanas. Veja os modos de mapa Feiras e Teia.\n\n**Quem tem feira:** cada reino grande tem a **feira da capital** e pode ter mais: uma cidade vira **sede de feira** própria quando fica a mais de **250 km** das outras sedes do reino (e já é Aldeia ou maior), ou quando tem um **Mercado** pronto e fica a mais de **100 km**. Uma sede já formada só se desfaz se outra sede chegar a menos de 70% dessa distância. No máximo **6 feiras** por reino; cada cidade compra e vende na sede mais próxima (o cartão da cidade mostra qual). Fora isso, **todo povo cuja capital já é Vila** (ou maior) tem a **sua própria feira** nela, perto ou longe de você; um povo cuja capital ainda é Aldeia ou Acampamento compra e vende na feira mais próxima (até 850 km). Um povo novo, ou cuja capital acabou de virar Vila, ganha a sua feira em até meio ano. **Bandos não têm feira:** trocam do acampamento por [[tratados-comerciais|tratados]].\n\nA janela de uma feira mostra a sua [[centros-comerciais|centralidade]]: quanto passa por ela, o [[pedagio|pedágio]] que rende, as ligações, a [[variedade]] e a capacidade dos mercadores.\n\n**O cartão da feira** tem duas páginas. **Estoque**: o mesmo quadro do estoque do reino (estoque, produção, consumo, saldo, meses e tendência de cada bem), mas somando só os [[celeiro|celeiros]] das cidades daquela feira, com a lista dessas cidades no topo (clique numa para abrir a cidade). A tendência da feira é juntada mês a mês enquanto o jogo está aberto. **Mercado**: os preços, oferta × demanda e a centralidade. Para abrir: no modo de mapa **Feiras**, clique na região colorida de uma feira, longe das cidades (cidades e unidades têm prioridade; se o clique cai sobre várias coisas, a feira aparece por último na lista **Neste ponto**). Também abre pelo [[livro-de-contas|Livro de Contas]] → Estoque, escolhendo a feira em **Mostrar**. Numa feira estrangeira só aparece o depósito dela com a oferta e a demanda, quando chegam até você; sem isso, só o Mercado.",
    aliases: ["feira", "preço", "preços", "comércio", "caravanas"],
  },
  {
    id: "bens",
    title: "Bens",
    category: "economia",
    summary: "30 bens em seis grupos: Sustento, Materiais, Metais, Estratégicos, Oficina e Luxo.",
    body:
      "Trinta bens em seis grupos: Sustento, Materiais, Metais, Estratégicos, Oficina e Luxo. **Todo bem tem destino**: o exército (grão, armas, cavalos, ferro), a produção e as obras (ferramentas, pedra, madeira), a população (cestas) e os templos (incenso → [[fe|Fé]]). Sem demanda o preço cai e a oficina fecha. Veja a categoria **Bens** para cada um.",
    aliases: ["bem", "mercadorias"],
  },
  {
    id: "recursos",
    title: "Jazidas e recursos",
    category: "economia",
    summary: "Depósitos naturais (minas, florestas, pastos) que a Extração aproveita; algumas minas se esgotam.",
    body:
      "Uma obra de jazida (mina, salina, haras…) só usa jazidas a até **100 km** da cidade (a sua área de segurança) **e em terra do seu reino** (ocupada na guerra, a terra serve ao ocupante): jazida em terra de ninguém ou na terra de outro povo não vale (se a fronteira recuar, a mina para de render). Cada jazida serve a uma obra só: se uma jazida perto já é explorada por outra cidade sua, o cartão diz **qual cidade**. No cartão da cidade, **Jazidas** lista as próximas com a distância e o motivo de cada uma estar livre ou não (o mesmo motivo que o jogo usa para aceitar ou recusar a obra), e **Ver área** mostra no mapa o **território da cidade** (lavado de dourado, com contorno), o **círculo de 100 km** da área de segurança e um anel dourado pulsando em cada jazida que é dela; tudo fica no mapa até você apertar **✕ Fechar** no topo da tela (ou Esc). Veja [[territorio-cidade|Território da cidade]]. Jazidas nascem da Terra real (bioma, relevo, rios, costa, latitude) e da [[seed]]: cobre e ferro nas cordilheiras, **estanho raríssimo**, cavalos na estepe, sal, incenso. Algumas só aparecem com Ideias; minas se esgotam. Uma construção de **Extração** precisa de uma jazida no raio da cidade. Passe o mouse num depósito do mapa para ver o nome. Fazenda, Pastagem, Lenhadores e as outras extrações de campo não usam jazida: dependem da [[terra-ao-redor]].",
    aliases: ["jazida", "jazidas", "depósito", "depósitos", "recurso"],
  },
  {
    id: "terra-ao-redor",
    title: "Terra ao redor",
    category: "economia",
    summary: "Quanto da terra em volta da cidade serve a cada Extração de campo, em %; 0% recusa a obra.",
    body:
      "Cada cidade lê a terra num raio em volta dela (cerca de **30 km × √(estágio + 1)**: maior quando a cidade cresce) e ganha sete potenciais: **Campos** (Fazenda, Linhal), **Pasto** (Pastagem), **Pomar** (Pomar), **Pesca** (Pesqueiro; 100% com costa a até 15 km, senão pelo tamanho dos rios), **Mata** (Lenhadores: floresta inteira, pântano meio, bosque e cerrado nas terras úmidas, e um pouco de **mata ciliar** — palmeiras, acácias, sicômoros — nos grandes rios), **Rocha** (Pedreira: morros e montanhas; **rocha do deserto** — calcário, arenito, hamada; **escarpas e vales encaixados**, como os penhascos do Nilo; pedras de campo em quase toda parte, menos no pântano) e **Barro** (Barreiro: margens de rio e pântano, um pouco nas planícies úmidas).\n\nA terra segue a Terra real: o **Nilo** tem pedra boa e pouca madeira (o Egito importava cedro), a **Mesopotâmia** e os deltas têm barro de sobra e pouca pedra (por isso tijolos), mares de areia não têm mata nenhuma.\n\nNo cartão da cidade cada potencial aparece como um chip com o **%**. Um chip **riscado com —** é **0%**: aquela obra é **recusada** ali. Com mais de 0%, o **nível máximo** da obra é o % ÷ 20 arredondado para cima (12% → nível 1; 45% → nível 3; 81% ou mais → nível 5) e a produção sai multiplicada por **% × 1,5** para Campos, Pasto, Pomar e Pesca (12% rende ×0,18; 100% rende ×1,5). Para **Mata, Rocha e Barro** é **0,5 + %** (12% rende ×0,62; 100% rende ×1,5): terra pobre dá **poucos níveis**, não níveis inúteis. Passe o mouse no chip para ver as obras, o nível e o rendimento.\n\nAntes de fundar, o [[colono]] mostra os mesmos chips para o lugar onde está: passe o mouse em **Colonizar** (ou abra o painel da unidade) e veja a terra, o mar e as [[recursos|jazidas]] a até 100 km que a nova Aldeia teria. Mova a hoste e a prévia muda.\n\n**Cidade recém-fundada:** a terra dela aparece no cartão **no mesmo dia**, pela mesma regra (antes uma aldeia fundada naquele mês mostrava todos os chips riscados até o primeiro mês dela). Uma aldeia na beira do **Nilo** tem, por exemplo, Campos 50–70%, Pesca 100%, Barro 25–80% e Rocha 30–45%.\n\nA terra ao redor diz **o que** a cidade pode explorar; o [[territorio-cidade|território da cidade]] diz **de quem** é a terra e as jazidas.",
    aliases: ["terra", "potencial", "potenciais", "campos", "pasto", "mata", "rocha", "barro", "pesca"],
  },
  {
    id: "territorio-cidade",
    title: "Território da cidade",
    category: "economia",
    summary: "Cada cidade tem a sua terra, que cresce com a população; o reino é a soma delas. Área de segurança de 100 km.",
    body:
      "Toda cidade de um povo assentado (tribo ou acima) tem o **seu território**: as células do reino que são dela. A **borda do reino é a soma dos territórios** das suas cidades; não existe terra do reino sem cidade. Bandos continuam com bordas errantes.\n\n**Crescimento:** o território cresce sobre **terra livre** conforme a **população** da cidade (o raio sobe com a raiz da população). Uma aldeia recém-fundada, com mil pessoas, tem quase só a própria célula; uma Vila de 5 mil, algumas dezenas de km; uma grande cidade, centenas. Em paz ele **nunca toma terra de outro reino**; entre duas cidades suas, a terra fica com a mais próxima.\n\n**Área de segurança de 100 km:** cada cidade tem um raio de 100 km. Toda [[recursos|jazida]] dentro dele **e em terra do seu reino** é dessa cidade; jazida em terra de outro reino nunca é usada.\n\n**Fundar:** nenhuma cidade nova (sua ou da IA) nasce a **menos de 100 km** de outra, nem a menos de ~10 km de uma jazida. Fundar dentro do território de uma cidade sua **divide** a terra: as células mais próximas da nova passam para ela, **menos** as que estão a até 100 km de uma cidade que já existe (a área de segurança protege a terra e as jazidas dela). Em terra de outro reino não se funda.\n\n**No mapa:** no cartão da cidade, **Ver área** mostra o território (dourado, com contorno), o círculo de 100 km e as jazidas que são dela; **✕ Fechar** (ou Esc) apaga. Com um [[colono]] selecionado a terra fica verde (boa para fundar), amarela (terra pobre) ou vermelha (não se funda), com os círculos vermelhos de 100 km e a prévia da divisão. No mapa **Reinos**, de perto, uma linha pontilhada fina separa as terras das suas cidades.\n\n**Guerra:** só se conquistam cidades. Quando uma cidade cai no cerco, ela é ocupada com todo o seu território; a posse definitiva vem na paz com **Ceder o ocupado**.",
    aliases: ["território da cidade", "territorio da cidade", "área de segurança", "ver área"],
  },
  {
    id: "lotes",
    title: "Lotes e construções",
    category: "economia",
    summary: "Espaços de obra de cada cidade: Extração, Oficinas e Instituições.",
    body:
      "Cada cidade tem lotes (mais com o [[estagios|estágio]]). Neles se constroem **Extração** (ligada a uma [[recursos|jazida]]), **Oficinas** (transformam bens) e **Instituições** (Escola, Templo, Armazém, Mercado, Porto, Estrada). Obras consomem pedra, madeira, ferramentas e [[mao-de-obra|mão de obra]]; o ritmo depende das ferramentas e do setor de construção do [[orcamento|Orçamento]]. Artesãos e letrados com poupança também constroem sozinhos.\n\n**Como a IA constrói:** primeiro os básicos (lenha, pedra, forja, barro); depois guarda **1 lote em 3** para Instituições conforme a necessidade da cidade (Armazém na fome, Mercado na sede de feira, Porto na costa, Escola em Vila, Estrada fora da capital, Templo e Casa do Governador com revolta); esse lote espera os materiais (vindos do estoque nacional) e os investidores das cidades da IA não o ocupam. Em mês alternado, sobe um nível de um lote antes de abrir outro. Reinos distantes compram **obras** de uma vez por ano (até +24% de produção); quando viram vizinhos, essas obras aparecem como lotes construídos.\n\n**De onde sai o material:** os bens de uma obra da Coroa saem do **celeiro da própria cidade**, depois das **outras cidades da mesma feira** (sem frete). Com a caixa **Usar estoque nacional** marcada, o que ainda falta vem de cidades suas de **outras feiras**, com um [[frete]] enorme (veja [[estoque-nacional]]). Obras de artesãos e letrados usam só o celeiro da própria cidade. O valor em dinheiro sai do **Tesouro** (obra da Coroa) ou da poupança dos investidores.\n\n**Primeiro nível com as mãos:** o **nível 1** de toda Extração sem Ideia (Fazenda, Pomar, Pastagem, Pesqueiro, Linhal, **Lenhadores**, **Pedreira**, **Barreiro**, Salina, Carvoaria, incenso, especiarias, corantes) custa só **40 de obra + 10 de Riqueza**: machado de pedra e mãos nuas. O nível 1 da **Ferraria** (Pedra e osso) e da **Olaria** (Fogueira) custa **60 de obra + 15 de Riqueza**, sem bens. Do nível 2 em diante vale o custo normal (madeira, pedra e **ferramentas**): por isso a Ferraria é a chave do crescimento. Toda cidade nova começa com **20 de madeira, 10 de pedra e 3 de ferramentas** no celeiro, além do grão. **Ferramentas lascadas em casa:** mesmo sem lote, cada cidade lasca algumas ferramentas de pedra com o que tem no celeiro (**2 pedra + 1 madeira**, ou **1 gado** como cabo de osso onde falta madeira; cerca de **0,25 por mil pessoas por mês**) até guardar **12**: dá para os níveis 2 das extrações, não para oficinas e instituições grandes. Para mais, a **Ferraria** ou o comércio. A Ferraria já pode ser erguida numa Aldeia e também aceita osso no lugar da madeira.\n\n**Painel de obras:** à direita da tela, entre Unidades e Diplomacia, o painel **Obras** lista toda construção em andamento nas suas cidades: cidade, obra e nível, uma barra dourada com o quanto já foi feito e o **tempo que falta**. A obra de cada mês vai para os lotes da cidade **em ordem**, então um lote espera os de antes; **parada** quer dizer que a cidade não tem obra neste mês (faltam ferramentas, material ou mão de obra). Clique numa linha para abrir a cidade e voar até ela.",
    aliases: ["lote", "construção", "construções", "obras", "oficina", "oficinas"],
  },
  {
    id: "metodos",
    title: "Métodos de produção",
    category: "economia",
    body:
      "Cada construção tem 2–3 métodos, liberados por [[pesquisa|Ideias]]: por exemplo a Ferraria passa do bronze ao ferro. Métodos melhores produzem mais ou trocam os insumos.",
    aliases: ["método", "métodos"],
  },
  {
    id: "eficiencia",
    title: "Eficiência",
    category: "economia",
    body:
      "Produção = base × trabalhadores × ferramentas (até ~+50%, consumindo ferramentas) × [[instrucao|Instrução]] × Ideias.",
  },
  {
    id: "celeiro",
    title: "Celeiro e estoque",
    category: "economia",
    body:
      "Cada cidade guarda comida no celeiro; sem celeiro, a comida estraga. O estoque do reino e o [[tesouro|Tesouro]] aparecem no [[livro-de-contas|Livro de Contas]]; o estoque de uma só [[feiras|feira]] (os celeiros das cidades dela somados) aparece no cartão da feira, clicando na região dela no modo de mapa Feiras. Exércitos em marcha comem do estoque.\n\n**Comida sustenta gente:** uma cidade do seu reino que não passa fome, tem ao menos um mês de comida no celeiro e produz pelo menos o que come **não encolhe** por causa da terra pobre em volta (deserto, costa seca): a comida das suas Fazendas, Pesqueiros e Pastagens segura o povo, e o que sobra além do que ela come deixa a cidade crescer (até 1,5 vez a gente de hoje). Uma cidade que vive de comida comprada na feira depende da terra em volta.",
    aliases: ["estoque", "comida"],
  },
  {
    id: "tratados-comerciais",
    title: "Tratados comerciais",
    category: "economia",
    body:
      "Contratos entre povos (reinos, tribos e **bandos**): um bem, quantidade por mês, preço e duração. Um bando não tem feira nem celeiro: troca o que caça e cria (peixe, gado, frutas, madeira, lã, cavalos; ~1 por mês a cada 200 pessoas) e compra a preço justo se tiver Riqueza. Você propõe ou a IA manda a carta; a resposta à sua proposta chega na hora como aviso (**assinado** ou **recusado**). Uma carta da IA para você espera a resposta por **180 dias**; se o prazo passar, ela some sozinha e o cartão fecha ao clicar, com o aviso de que a carta expirou. Ficam na aba Tratados do [[livro-de-contas|Livro de Contas]]. Os reinos da IA também comerciam entre si, inclusive os distantes (cada um olha a cada 3 anos se falta um bem que o vizinho tem barato).\n\n**De qual feira para qual:** todo tratado diz de qual feira o bem sai e em qual chega (coluna **De → Para**). Na proposta, **Sua feira** já vem marcada com a que mais precisa do bem (importar) ou a que tem mais sobra (exportar), e **Feira deles** com a que tem mais sobra (ou mais falta); dá para trocar as duas. Tratados antigos usam a feira da capital; bandos trocam do acampamento.\n\n**Frete:** o bem viaja pela [[teia-de-comercio|teia]] e paga o [[frete]] pela distância entre as duas feiras; **quem recebe paga** (se quem recebe é um bando, paga quem vende). Sem caminho pela teia, o frete conta a linha reta × 1,5. A proposta mostra o frete estimado por mês. Quem importa só aceita se preço + frete ainda valer a pena.\n\n**Quando aceitam:** a resposta é **só econômica**: boas relações não fazem ninguém vender com prejuízo. Um **reino ou tribo com aldeia** vende só se o seu preço for **pelo menos 10% acima** do preço da feira dele **e** se ele tiver em estoque **mais de 3 meses** da quantidade pedida; compra se o seu preço for **10% abaixo** da feira dele, ou até 20% acima se ele produzir menos do que consome. Um **bando** vende o que caça e cria (~1 por mês a cada 200 pessoas, somando todos os tratados dele daquele bem) a pelo menos o preço-base; compra até 10% acima do preço-base se tiver Riqueza para dois meses. Recusado? Ofereça um preço melhor, peça menos por mês ou procure quem tem **sobra** daquele bem (a carta de proposta mostra quem tem sobra ou falta).",
    aliases: ["tratado comercial", "contrato"],
  },

  // ---------------- M5 Teia de Comércio ----------------
  {
    id: "teia-de-comercio",
    title: "Teia de Comércio",
    category: "economia",
    summary: "Todas as feiras do mundo ligadas por terra, rio e mar; os mercadores seguem o caminho mais barato e passam pelas feiras do meio.",
    body:
      "Toda [[feiras|feira]] do mundo se liga sozinha às vizinhas e forma uma rede, a **Teia**. Há três tipos de ligação: **terra** (mesma massa de terra, até 900 km), **rio** (as duas feiras no mesmo grande rio, até 1200 km, com frete 30% mais barato) e **mar** (duas feiras portuárias, até 2500 km; acima de 600 km exige a Ideia **Vela** de um dos donos; frete 40% mais barato). Cada feira fica com as 6 ligações mais curtas, e toda feira sua se liga à sua feira mais próxima (estrada real).\n\n**Mercadores andam pela teia:** o comércio espontâneo não fica só entre vizinhas. A mercadoria vai pelo caminho mais barato e passa pelas feiras do meio, que cobram [[pedagio|pedágio]] e ganham volume. Cada ligação tem **capacidade** por mês: quando enche, os mercadores procuram outro caminho. **A guerra fecha** a ligação entre feiras de donos inimigos (tracejado vermelho no mapa) e o comércio desvia. Feiras bem colocadas (estreitos, istmos, encontros de rios) viram [[centros-comerciais|centros comerciais]].\n\nA teia muda com feiras novas, portos, Ideias e guerras. Ela aparece só no modo de mapa **Teia** (botão Mapa ou tecla M): ligações mais grossas onde passa mais mercadoria, centros com anéis de prata e de ouro, e as suas [[rotas-da-coroa|Rotas da Coroa]] em lápis-lazúli com um fio de ouro. Clique numa feira para abrir a janela dela.\n\n**Como ler o mapa:** cada feira é uma moeda da cor do dono com uma **balança**; centro mundial tem anel de ouro brilhando, centro regional anel de prata e a sua feira anel de pergaminho. Os nomes dos centros mundiais aparecem sempre; os dos regionais e os seus ao aproximar; os das demais feiras de perto. Enquanto o modo Teia está ligado, os medalhões das Nascentes e os Veios se apagam e os estandartes das cidades ficam esmaecidos, para a teia aparecer sozinha, e uma **legenda** acima do botão Mapa mostra as cores (dobre-a tocando no título). Só aparecem as feiras dos povos que você já conhece (e uma ligação só quando as duas pontas são conhecidas): explore o mundo para descobrir os outros povos e ver o resto da teia.",
    aliases: ["teia", "teia comercio", "teia-comercio", "rede de feiras", "ligação", "ligações"],
    see: ["feiras", "pedagio", "centros-comerciais", "variedade", "rotas-da-coroa", "frete"],
  },
  {
    id: "pedagio",
    title: "Pedágio",
    category: "economia",
    summary: "Cada feira estrangeira de passagem cobra 3% do valor da mercadoria, e o dono ainda recebe metade do imposto sobre bens.",
    body:
      "Quando os mercadores levam um bem de uma feira a outra passando por feiras do meio, cada feira **estrangeira** de passagem (de um dono que não é o de origem nem o de destino) cobra **3% do valor** da mercadoria para o seu dono. Toda feira de passagem também rende ao dono **metade do imposto sobre bens** que ele cobra daquele bem. O pedágio aparece na janela da feira e entra no [[tesouro|Tesouro]] como comércio.\n\nPor isso uma feira no meio do caminho de muita gente enriquece: veja [[centros-comerciais]]. Os mercadores evitam caminhos com muitas feiras estrangeiras quando há outro quase tão bom. As [[rotas-da-coroa|Rotas da Coroa]] não pagam pedágio.",
    aliases: ["pedágio", "pedágios", "trânsito", "passagem"],
  },
  {
    id: "centros-comerciais",
    title: "Centros comerciais",
    category: "economia",
    summary: "Feiras por onde passa muita mercadoria viram centros regionais (anel de prata) ou mundiais (anel de ouro).",
    body:
      "Todo mês cada feira soma o que **passa por ela** a caminho de outra, mais metade do que **sai** dela e do que **chega** nela. As **3 maiores** do mundo (com pelo menos 30 unidades de passagem) viram **centros mundiais**: anel de ouro pulsando no modo Teia. As seguintes, até cerca de 12% das feiras (com pelo menos 8 de passagem), viram **centros regionais**: anel de prata. Quando uma feira sua sobe de nível, a Crônica avisa.\n\nUm centro cobra mais [[pedagio|pedágio]], negocia mais (mais imposto sobre bens) e atrai mercadores. Para criar um: concentre bens diferentes numa feira ([[variedade]]), ponha a feira num lugar de passagem (estreito, istmo, encontro de rios, porto) e mantenha as ligações abertas (paz). A janela da feira mostra a **centralidade**: quanto passa, o pedágio, a origem e o destino, as ligações.",
    aliases: ["centralidade", "centro comercial", "centro regional", "centro mundial", "centro", "centros"],
  },
  {
    id: "variedade",
    title: "Variedade",
    category: "economia",
    summary: "Cada bem além de 6 com estoque suficiente soma 7% à capacidade dos mercadores da feira, até ×2,2.",
    body:
      "Mercadores gostam de feiras onde encontram de tudo. A **variedade** de uma feira é o número de bens que ela tem em estoque acima de um mínimo (3 unidades ou meio mês do próprio uso, o que for maior). Cada bem **além de 6** soma **7%** à capacidade dos mercadores da feira, até **×2,2**.\n\nA capacidade dos mercadores (quanto a feira consegue mandar por mês) cresce com a população e com a variedade. Concentrar recursos numa feira (com [[rotas-da-coroa|Rotas da Coroa]], por exemplo) cria um [[centros-comerciais|centro comercial]].",
    aliases: ["variedade de bens", "mercadores", "capacidade dos mercadores"],
  },
  {
    id: "rotas-da-coroa",
    title: "Rotas da Coroa",
    category: "economia",
    summary: "Rotas internas entre as suas feiras: um bem, uma quantidade por mês, de uma feira para outra; frete pago pelo Tesouro.",
    body:
      "Na aba **Rotas** do [[livro-de-contas|Livro de Contas]] você cria rotas entre as **suas próprias feiras**: escolha o bem, a feira de origem (a lista mostra a sobra de cada uma), o destino e a quantidade por mês (vem sugerida pela sobra). A rota segue o caminho mais barato da [[teia-de-comercio|teia]], não paga [[pedagio|pedágio]] e roda uma vez por mês. Até **12 rotas**.\n\n**Só a sobra viaja:** a origem guarda um mês do próprio uso; o resto pode sair. O [[frete]] sai do [[tesouro|Tesouro]] todo mês (linha **Fretes** do [[orcamento|Orçamento]]): barato perto, caro longe. A prévia mostra o frete antes de criar.\n\n**Por que uma rota para:** **Sem sobra na origem**, **Sem caminho pela teia** (guerra ou ligação perdida), **Tesouro sem dinheiro para o frete**, **Guerra no caminho** ou **Feira desfeita**. A rota volta sozinha quando o motivo some (menos Feira desfeita), e a Crônica avisa quando ela para e quando volta. Você pode **pausar**, **retomar**, mudar a quantidade ou cancelar.\n\nPrecisa de **duas feiras ou mais**: veja em [[feiras]] como uma cidade vira sede de feira. A IA também cria rotas quando uma feira dela tem falta de um bem que outra tem de sobra. No modo de mapa Teia as rotas aparecem em lápis-lazúli com um fio de ouro; paradas ficam esmaecidas.\n\n**Ligação com a capital:** uma Rota da Coroa ativa entre a feira de uma cidade e a feira da capital conta como **ligação** (igual a rio ou Veio) e baixa a [[lealdade|revolta]] dessa cidade.",
    aliases: ["rota da coroa", "rotas", "rota interna", "rotas internas"],
  },
  {
    id: "frete",
    title: "Frete",
    category: "economia",
    summary: "Custo de levar bens pela teia: por unidade, 0,04 × (km ÷ 100) × (1 + km ÷ 600). Barato perto, caro longe.",
    body:
      "Uma fórmula só para as [[rotas-da-coroa|Rotas da Coroa]], os [[tratados-comerciais|tratados]] e as obras com [[estoque-nacional]]. A distância é a do caminho mais barato pela [[teia-de-comercio|teia]], com rio valendo 0,7 e mar 0,6 do km de terra. Por unidade: **0,04 × (km ÷ 100) × (1 + km ÷ 600)** moedas. O frete cresce **bem mais rápido que a distância**:\n\n**100 km** ≈ 0,05 · **300 km** ≈ 0,18 · **1000 km** ≈ 1,07 · **2000 km** ≈ 3,5 · **4000 km** ≈ 12,3 moedas por unidade.\n\nNas Rotas da Coroa o Tesouro paga. Nos tratados paga **quem recebe** (bando que recebe: paga quem vende); sem caminho pela teia, conta a linha reta × 1,5. Nas obras com estoque nacional o frete é **4×** esse valor (mínimo de 5 moedas por bem). O comércio espontâneo dos mercadores não paga frete: o custo dele está no preço.",
    aliases: ["fretes", "custo de transporte", "transporte"],
  },
  {
    id: "estoque-nacional",
    title: "Estoque nacional nas obras",
    category: "economia",
    summary: "Obras da Coroa usam o celeiro, depois a mesma feira (grátis); marcando a caixa, outras feiras com frete ×4.",
    body:
      "Uma obra da Coroa pega os bens nesta ordem: **1.** o celeiro da própria cidade; **2.** as outras cidades da **mesma feira**, sem [[frete]] (cada uma cede até 3/4 do que tem); **3.** só com a caixa **Usar estoque nacional** marcada no menu **Construir**: cidades suas de **outras feiras**, da mais perto para a mais longe, pagando um frete **enorme** (4× o frete normal, no mínimo 5 moedas por bem).\n\nA caixa começa **desmarcada** sempre que o menu abre. Cada obra mostra de onde viriam os bens (“celeiro · feira · outras feiras”) e o frete antes de confirmar; a prévia é aproximada (≈) porque os celeiros chegam ao painel a cada ~10 dias. Com a caixa desmarcada e bens faltando, a obra é recusada e o cartão diz quanto existe no reino em outras feiras e quanto custaria o frete. Obras de artesãos e letrados nunca usam o estoque nacional.\n\n**Quanto tem cada feira?** O [[livro-de-contas|Livro de Contas]] → Estoque mostra o reino inteiro, uma cidade ou uma feira (caixa **Mostrar**). No modo de mapa **Feiras**, um clique na região de uma feira abre o cartão dela já na página **Estoque**: o mesmo quadro, só com os celeiros das cidades daquela feira, que é o que uma obra ali pega sem frete. Veja [[feiras]].",
    aliases: ["estoque nacional", "usar estoque nacional"],
  },

  // ---------------- Pesquisa ----------------
  {
    id: "pesquisa",
    title: "Pesquisa e Ideias",
    category: "pesquisa",
    summary: "Escolha a próxima Ideia na árvore; letrados e Instrução geram os pontos.",
    body:
      "As Ideias formam uma **árvore de pesquisa**: você pesquisa qualquer Ideia cujos pré-requisitos já tenha, esteja onde estiver. Os pontos por mês vêm dos [[camadas|letrados]], da [[instrucao|Instrução]] e do setor de educação do [[orcamento|Orçamento]].\n\nAs Ideias ainda se espalham pelo mapa como **frentes brilhantes**: quando a frente de uma Ideia chega pelos vizinhos, ela fica até ~75% mais barata para você ([[difusao|bônus de difusão]]).\n\n**O que tranca uma Ideia:** os pré-requisitos (setas na árvore) e, em algumas, o **porte do povo**: Escrita e Bronze, por exemplo, exigem uma **Chefia** (30 mil pessoas) e outras um **Reino** (110 mil pessoas, capital Vila e escrita). Escolas do Lume exigem Lume guardado. Não há trava de ano: o cartão de cada Ideia diz exatamente o que falta.\n\n**Pontos nunca se perdem:** se você esquecer de escolher uma Ideia, os pontos do mês ficam **guardados** (o painel mostra quantos) e entram inteiros na próxima Ideia que você escolher; a sobra de uma Ideia concluída também fica guardada. Ideias liberam [[metodos|métodos de produção]] e tipos de [[unidades|unidade]].",
    aliases: ["ideias", "ideia", "árvore", "tecnologia", "pontos de pesquisa"],
  },
  {
    id: "difusao",
    title: "Bônus de difusão",
    category: "pesquisa",
    body:
      "Quando a frente de uma Ideia que um vizinho já conhece chega ao seu reino, pesquisá-la fica até ~75% mais barato. Fechar fronteiras protege a tradição, mas atrasa.",
    aliases: ["difusão", "frente", "frentes"],
  },
  {
    id: "escolas-de-magia",
    title: "Escolas de magia e Engenho",
    category: "pesquisa",
    body:
      "Algumas Ideias são **escolas de magia** (Astromancia, Geomancia, Hidromancia, Escrita Viva): dão [[lume|Lume]], mas dependem dele. **Engenho** são Ideias sem Lume (Alavanca, Metalurgia, Calendário, Irrigação), fracas antes do Ano 0 e as únicas que sobrevivem a ele, espalhadas pelo culto herético das Mãos Nuas.",
    aliases: ["engenho", "escola de magia", "mãos nuas"],
  },

  // ---------------- Guerra ----------------
  {
    id: "guerra",
    title: "Guerra",
    category: "guerra",
    summary: "Declare pelo cartão diplomático; aliados são chamados; batalhas e cercos decidem.",
    body:
      "Declare guerra pelo [[cartao-diplomatico|cartão diplomático]] de um povo: reino, tribo ou bando. Um bando pode atacar o seu povo e ser atacado por você; o acampamento dele não se sitia nem se anexa, então a paz com um bando é branca ou um **tributo** em Riqueza (metade do cofre do vencido, até 60). Entre si, os povos da IA não guerreiam com bandos. Tribos e bandos não têm a velha leva: recrutam [[guerreiros|Guerreiros da Tribo]]. Os [[alianca|aliados]] dos dois lados são chamados e decidem se entram. Guerra revela todo o território do inimigo e abre a fronteira dele para os seus [[exercito|exércitos]].\n\nVença [[batalhas]], tome cidades em [[cerco|cercos]] e negocie a paz. O cansaço de guerra pesa na [[lealdade]].\n\n**Como a IA guerreia:** ela só declara guerra de verdade a quem as hostes dela alcançam a pé, ou a quem está do outro lado do mar quando tem [[frota]] para levar tropa. As hostes dela nunca miram o que está além da água (isso fica para as expedições da [[marinha]]); chegando a uma cidade inimiga, com ou sem muralha, põem [[cerco]]. Uma hoste sangrada volta para casa e, descansada (moral alta), volta à luta. Um povo da IA em guerra **sem hoste nenhuma** recruta uma hoste inteira na hora e, se o inimigo já está a ~60 km de uma cidade dele ou a cerca, chama o povo às armas: uma **milícia** de 20% da gente da cidade (até 5 mil). Entre dois povos da IA, uma guerra **sem frente** (nenhuma hoste nem capital de um lado na mesma terra firme que uma cidade do outro, e nenhuma expedição pelo mar em curso) acaba em paz branca depois de ~4 meses.",
    aliases: ["declarar guerra", "paz", "inimigo"],
  },
  {
    id: "exercito",
    title: "Exércitos",
    category: "guerra",
    summary: "Um grupo de unidades que marcha junto; existe até morrer ou ser dissolvido.",
    body:
      "Um exército é um grupo de [[unidades]]. Selecione e clique no destino: aparece a rota com tempo de viagem e trechos coloridos (desgaste em vermelho, travessia de rio em âmbar). Clique de novo para confirmar.\n\n**Várias coisas no mesmo ponto:** se o clique cai sobre mais de uma coisa (hostes, frotas, colonos, uma cidade), abre uma pequena lista **Neste ponto** para você escolher qual queria; Esc ou um clique fora fecha.\n\nDá para **separar** unidades num exército novo, **juntar** exércitos no mesmo lugar e **dissolver** unidade por unidade. Marcha: ~15–25 km/dia, mais rápido em estradas e sobre os [[veios|Veios]]. Não se entra em território fechado ([[fronteiras]]). A pé, a rota contorna lagos e estreitos (rios se cruzam a vau); um destino do outro lado da água é recusado com o motivo: para atravessar, embarque numa [[frota]].",
    aliases: ["exércitos", "hoste", "marcha", "separar", "juntar", "dissolver"],
  },
  {
    id: "batalhas",
    title: "Batalhas",
    category: "guerra",
    body:
      "Quando exércitos inimigos se encontram abre-se uma bolha de batalha de 1–6 dias; reforços entram. O cartão de batalha mostra três atos e duas decisões: **Comprometer reservas** ou **Recuar**. Moral, qualidade (Ideias, equipamento) e número decidem. Batalhas viram marcos com nome no mapa.\n\nO cartão **só abre quando você pede**: clique na hoste em combate (ou no marcador da batalha), ou use **Ver a batalha** no aviso que chega.",
    aliases: ["batalha"],
  },
  {
    id: "cerco",
    title: "Cercos",
    category: "guerra",
    body:
      "Para tomar uma cidade, cerque-a: as muralhas têm resistência e a guarnição tem comida. A cidade cai por fome, assalto ou surtida fracassada. O prodígio Tremor derruba muralhas.\n\nUma cidade cercada mostra na placa uma **barra vermelha ⚔** com o quanto falta para cair; passe o mouse para ver a muralha, a guarnição e os dias de comida. O cartão do cerco abre quando você clica na hoste que cerca ou em **Ver o cerco** no aviso.\n\n**Conquista: só cidades.** Hostes não tomam terra sozinhas: marchar por um reino não muda nenhuma célula de dono. Quando uma cidade cai, ela fica **ocupada na hora com todo o seu [[territorio-cidade|território]]** (você já usa a terra e as [[recursos|jazidas]] dela). Uma hoste do dono parada sobre a cidade ocupada, sem inimigo por perto, a **liberta**. Na paz, os termos **Ceder o ocupado** passam para você as cidades ocupadas com o território de cada uma; a paz branca devolve tudo.",
    aliases: ["cercos", "muralhas"],
  },
  {
    id: "saque",
    title: "Saque",
    category: "guerra",
    body: "Exércitos em território inimigo podem saquear: a Riqueza vai para o seu [[tesouro|Tesouro]], mas a terra fica esgotada para o suprimento.",
    aliases: ["saquear", "pilhagem"],
  },

  // ---------------- Unidades e suprimento ----------------
  {
    id: "unidades",
    title: "Unidades",
    category: "unidades",
    summary: "Construídas nas cidades com bens, Riqueza, mão de obra e tempo; mantidas com soldo.",
    body:
      "Cada cidade constrói unidades na sua janela. Custam bens, [[riqueza|Riqueza]], [[mao-de-obra|mão de obra]] e tempo, e se mantêm com soldo e bens por mês. Tipos iniciais: [[guerreiros|Guerreiros da Tribo]] (já no Acampamento ou na Aldeia), [[lanceiros|Lanceiros]], [[arqueiros|Arqueiros]] e [[cavaleiros|Cavaleiros]]. [[pesquisa|Ideias]] liberam [[carro-de-guerra|Carros de Guerra]], [[falange|Falange]], [[arqueiros-montados|Arqueiros Montados]], [[arqueiros-compostos|Arqueiros de Arco Composto]], [[cavalaria-pesada|Cavalaria Pesada]] e os [[marinha|navios]]. E as civis: [[colono|Colono]] e [[explorador|Explorador]].\n\nCada cidade tem uma fila de até **4** unidades; cancelar devolve metade da Riqueza e toda a mão de obra.\n\nCada unidade tem **homens sãos, feridos e mortos**: feridos voltam com o tempo (barra verde), mortos não.\n\n**Fila à vista:** uma cidade sua que está produzindo unidades ou navios mostra um **medalhão** à esquerda da placa, com o ícone da unidade em produção, um anel dourado que enche com o progresso e **+N** quando há mais na fila. Passe o mouse para ver a fila inteira com os dias que faltam; abra a cidade para mudá-la.\n\n**A IA usa as mesmas unidades:** em guerra de verdade (não nas guerras resolvidas à distância) ela recruta na capital uma unidade por vez mantendo uma mistura de **linha** (metade), **atiradores** (30%) e **choque** (20%), sempre a melhor que as suas Ideias liberam e que o tesouro paga. Fora de guerra, com o tesouro sangrando ou acima do limite de suprimento, manda hostes paradas de volta para casa.",
    aliases: ["unidade", "tropas", "recrutar", "construir unidade"],
  },
  {
    id: "guerreiros",
    title: "Guerreiros da Tribo",
    category: "unidades",
    body: "A unidade militar de quem ainda não tem Vila: homens do clã com lanças de pau e fundas. Recrutam-se já no **Acampamento** de um bando ou na **Aldeia** de uma tribo, sem Ideia, baratos e rápidos (poucos homens, pouca mão de obra). Frágeis contra soldados de ofício: com uma Vila, passe a [[lanceiros|Lanceiros]]. Tribos e bandos da IA usam a mesma regra (nada de hostes surgidas do nada).\n\nA fila da cidade mostra quantos dias faltam; pronta, a unidade aparece no povoado como uma hoste nova (ou se junta a uma hoste parada ali). Uma hoste pequena só se desfaz quando cai abaixo de **metade** da sua força cheia (ou de 100 homens, o que for menor).",
    aliases: ["guerreiros", "guerreiros da tribo", "unidade tribal"],
  },
  {
    id: "lanceiros",
    title: "Lanceiros",
    category: "unidades",
    body: "A infantaria básica: barata, firme na defesa, boa contra cavalaria. Pede grão e armas.",
  },
  {
    id: "arqueiros",
    title: "Arqueiros",
    category: "unidades",
    body: "Atiram antes do choque e sofrem no corpo a corpo. A Ideia Arco Composto libera uma unidade melhor, os [[arqueiros-compostos|Arqueiros de Arco Composto]].",
  },
  {
    id: "cavaleiros",
    title: "Cavaleiros",
    category: "unidades",
    body: "Rápidos e fortes no ataque, caros de manter; só uma **Cidade** (20 mil) os forma, e o exército consome [[bem-cavalos|cavalos]] do mercado. A [[cavalaria-pesada|Cavalaria Pesada]] vem com Ideias.",
    aliases: ["cavalaria"],
  },
  {
    id: "carro-de-guerra",
    title: "Carros de Guerra",
    category: "unidades",
    body: "Carros puxados a cavalo: choque terrível em campo aberto, mas caros e poucos homens. Liberados pela Ideia Carro de Guerra.",
    aliases: ["carros de guerra", "carro de guerra"],
  },
  {
    id: "falange",
    title: "Falange",
    category: "unidades",
    body: "Muralha de lanças longas em fileiras cerradas: a infantaria pesada que segura qualquer carga. Liberada por Ideia.",
  },
  {
    id: "arqueiros-montados",
    title: "Arqueiros Montados",
    category: "unidades",
    body: "Flechas a galope: o terror da estepe. Enxergam longe e podem ser formados até numa Aldeia. Liberados por Ideia.",
  },
  {
    id: "arqueiros-compostos",
    title: "Arqueiros de Arco Composto",
    category: "unidades",
    body: "Arcos de chifre e tendão: flechas que voam o dobro. A evolução dos [[arqueiros|Arqueiros]], liberada pela Ideia Arco Composto.",
    aliases: ["arco composto"],
  },
  {
    id: "cavalaria-pesada",
    title: "Cavalaria Pesada",
    category: "unidades",
    body: "Cavaleiros couraçados: a carga que decide batalhas, e a unidade mais cara de manter. Liberada por Ideia.",
  },
  {
    id: "colono",
    title: "Colono",
    category: "unidades",
    summary: "Tira gente da cidade, come muita comida até fundar uma aldeia com Colonizar; mostra no mapa onde se pode fundar.",
    body:
      "Construído numa **Vila** ou maior, leva **1.000 pessoas** dela (a cidade precisa ter ao menos 2.000) e come muita comida por mês até assentar (o custo aparece antes de construir). Anda sozinho ou dentro de um exército. A ação **Colonizar** funda uma aldeia onde ele está; uma ordem de **Mover** só leva a coluna até lá, e ela **espera** você apertar Colonizar. O ícone acima dele diz se o lugar terá **terra** ou **mar** (acesso à costa). **Antes de fundar**, passe o mouse em **Colonizar** (ou abra o painel da unidade): ele mostra a [[terra-ao-redor]] que a nova Aldeia teria ali, em % por tipo (Campos, Pasto, Mata…; 0% riscado recusa a obra), e as jazidas conhecidas a até 100 km. A aldeia nasce no ponto exato onde o colono está. Se o lugar não serve (água, a menos de 100 km de outra cidade, a menos de ~10 km de uma jazida, terra de outro reino), a ordem é recusada com o motivo.\n\n**Cores da terra:** com o colono selecionado, a terra fica pintada (transparente, dá para ver o relevo por baixo): **verde** onde se pode fundar e a terra em volta sustenta a aldeia de 1.000 pessoas (verde mais forte, terra mais rica); **amarelo** onde se pode fundar, mas a terra é **pobre**: sustenta menos de 1.000 pessoas e a aldeia **encolhe** até esse número, a menos que as fazendas dela a alimentem, ou a aldeia dali teria **Campos 0%** (nenhuma Fazenda); **vermelho hachurado** onde não se pode fundar (água ou gelo, [[ermos|Ermo]], guarda de [[rascunhos|Rascunho]], terra de outro reino ou a menos de 100 km de uma cidade). Passe o mouse e a dica diz quantas pessoas a terra sustenta ali e os **Campos %** da aldeia que nasceria ali: a cor, a dica e o cartão da cidade leem a mesma [[terra-ao-redor]], então o que a dica promete é o que o cartão mostra.\n\n**Com o colono selecionado**, o mapa mostra também: um **círculo dourado de 100 km** em volta dele (a área de segurança que a cidade teria; fica **vermelho** quando ali não se pode fundar), **círculos vermelhos de 100 km** em volta de todas as cidades, de qualquer reino (dentro deles não se funda) e a **prévia do território**: as células que a cidade nova ganharia em dourado e, contornadas em vermelho, as suas cidades que perderiam terra. O quadro **Prévia da fundação** diz quem perde terra e se alguma perde jazida (anel vermelho no mapa). Passe o mouse pelo mapa e a dica ao lado do cursor diz se ali se pode fundar e, se não, por quê. Veja [[territorio-cidade|Território da cidade]]. Para colonizar além-mar, [[embarcar|embarque-o]] numa [[frota]].\n\n**A IA coloniza do mesmo jeito:** todo reino da IA (tribo ou maior) em paz, com Riqueza, comida sobrando, pouca revolta e uma **Vila** com gente de sobra manda, de tempos em tempos, uma coluna de colonos para a melhor terra livre ao alcance (até ~390 km da Vila) **que ela conhece** (o mapa conhecido do povo: em volta das suas cidades, o que seus [[explorador|exploradores]] e unidades viram e o que ganhou com [[compartilhar-mapas|mapas compartilhados]]; sem lugar conhecido, ela manda exploradores procurar terra e coloniza o que eles acharem): terra **verde** (que sustenta a aldeia de 1.000 e tem campos para lavoura, o mesmo verde que você vê ao escolher onde fundar), de preferência à beira de rio ou da costa, conferida com as mesmas regras de fundação que valem para você (100 km de qualquer cidade, fora de jazida, de [[ermos|Ermo]], da guarda de [[rascunhos|Rascunho]] e de terra alheia). Cada povo tem o seu temperamento: uns se espalham mais, outros menos; uma Chefia ou um Reino com terra livre por perto funda umas **2 a 5 cidades por século**. Em guerra, com fome, no vermelho ou no limite de cidades que o estágio governa, ela não coloniza. Uma coluna recusada ou sem caminho procura outro lugar ou volta para casa.\n\n**Por que não posso fundar aqui?** A dica do cursor, a ordem de Mover e o aviso dos colonos dizem o motivo exato: água ou gelo, terra de um [[ermos|Ermo]] (no deserto, a faixa de uns 70 km de um rio não é Ermo), a guarda de um [[rascunhos|Rascunho]] (com o nome e a distância; a margem de um grande rio a mais de 120 km dele fica fora), terra de outro reino, menos de 100 km de outra cidade ou em cima de uma jazida.",
    aliases: ["colonizar", "colonos", "colonização"],
  },
  {
    id: "explorador",
    title: "Explorador",
    category: "unidades",
    body:
      "Rápido e de olhar longo: revela o [[nevoa|mar de nuvens]] cerca de 3× mais longe que as outras unidades. Também sofre [[desgaste]]: longe das suas cidades perde homens, e esse é o limite natural de até onde chega a pé. Num [[barco-remo|Barco a Remo]] ele explora a costa.\n\n**Explorar sozinhos:** o botão **Explorar** na barra da unidade deixa os batedores escolherem o próximo destino por conta própria, preferindo terra livre e povos que você ainda não conhece. Quando ficam desfalcados (abaixo de 60% dos homens) dão meia-volta no caminho, voltam para casa e param. Toque de novo para retomar o comando.\n\n**Exploradores da IA:** tribos, chefias e reinos da IA também exploram. Uma vez por ano cada povo vê se há gente que ele ainda não conhece a até ~900 km da capital, na mesma terra firme; se houver, encomenda um explorador ali (no máximo um em campo; reinos e impérios, dois). Os batedores seguem em pernas de 150–350 km rumo à cidade desconhecida mais próxima e, ao chegar a ~180 km dela, o povo passa a conhecê-la (para tratados, comércio e guerra).\n\n**Atrás de terra para colonizar:** cada povo da IA tem um **mapa conhecido** (blocos de ~150 km): começa com as terras em volta das suas cidades (~220 km) e as herdadas do povo de onde ele saiu, e cresce com o que suas unidades veem, com o território dos povos com quem assina tratado ou guerreia e com o [[compartilhar-mapas|compartilhar mapas]]. A IA só manda [[colono|colonos]] para terra que **conhece**. Quando quer uma colônia e não conhece nenhum lugar bom, ela encomenda exploradores, que vão para a **terra desconhecida mais próxima** no anel em volta da Vila que quer crescer onde ela procura lugar para a colônia (~120–390 km dela), na mesma terra firme e em terra livre; o que eles enxergam entra no mapa, e a colônia vai para lá no ano seguinte. Enquanto o povo procura terra, o batedor prefere a terra desconhecida: só vai a uma cidade desconhecida se ela estiver a menos da metade da distância.\n\n**Pelo mar:** uma chefia, reino ou império da IA com porto e uma frota parada, em paz, às vezes (cerca de uma vez a cada três anos) embarca um explorador rumo a um povo que ainda não conhece em outra terra firme, ilha ou continente, a até ~900 km do porto (sem povo assim, a terra desconhecida do outro lado da água a até ~700 km). Se não há explorador no porto, encomenda um ali. A frota leva o batedor, o desembarca na costa e volta; em terra ele caça os povos desconhecidos dali e, sem nenhum, percorre a terra por até ~um ano e meio antes de se dissolver. No máximo um por povo e doze no mundo ao mesmo tempo.\n\nQuando não resta nada por conhecer ao alcance, ficam desfalcados ou passam 4 anos em campo, voltam e se dissolvem na cidade. Você os vê como qualquer outra unidade quando chegam perto das suas terras ou das suas unidades; muitas vezes vêm justamente atrás do **seu** povo.",
    aliases: ["exploradores", "exploração"],
  },
  {
    id: "suprimento",
    title: "Suprimento",
    category: "unidades",
    summary: "Cada cidade sustenta algumas unidades; acima disso, ou longe de cidades, há desgaste.",
    body:
      "Cada assentamento sustenta unidades militares conforme a população: **1 + 1 a cada 5 mil** pessoas (Acampamentos e Aldeias sustentam **1**). O limite é a soma do reino. Acima dele a barra fica **amarela**; muito acima (mais de 50%), **vermelha**.\n\nNa sua própria terra a unidade está sempre abastecida. Fora dela precisa estar a até **~220 km** de uma cidade sua ou em terra que você ocupa. Em terra de [[alianca|aliados]] e de quem tem [[fronteiras-abertas|fronteiras abertas]] ela pode entrar; [[portos-compartilhados|portos compartilhados]] e o [[estoque-frota|estoque de uma frota]] também abastecem.",
    aliases: ["abastecimento", "limite de suprimento"],
  },
  {
    id: "desgaste",
    title: "Desgaste",
    category: "unidades",
    summary: "Barra sobre cada unidade: vermelho perde homens, amarelo estável, verde cura feridos.",
    body:
      "Toda unidade tem uma barra: **vermelho** perde homens devagar (feridos morrem ~2% ao dia e, com excesso de unidades, território fechado ou orçamento cortado, sãos viram feridos), **amarelo** está estável, **verde** recupera ~3% dos feridos por dia. A cor final é a **pior** entre o [[suprimento]] e o setor de exército do [[orcamento|Orçamento]].\n\nUm ícone acima da unidade mostra o motivo: cidades sem capacidade (\"sustenta 2, há 4\"), longe de cidades, território fechado, sem comida ou orçamento cortado/apertado. Passe o mouse nele. Navios têm o seu próprio [[desgaste-mar|desgaste no mar]].",
    aliases: ["atrito", "attrition", "feridos", "mortos"],
  },
  {
    id: "fronteiras",
    title: "Fronteiras",
    category: "unidades",
    summary: "Não se entra em território alheio sem fronteiras abertas, aliança ou guerra.",
    body:
      "Suas unidades só entram em terra própria, de [[alianca|aliados]], de quem tem [[fronteiras-abertas|fronteiras abertas]] com você, ou de quem está em [[guerra]] com você. Ao apontar um destino bloqueado, a ordem é recusada e o cursor explica o motivo. Se o destino é livre mas o caminho cruza um reino fechado, a rota **contorna** esse reino por fora; se não houver volta, a ordem é recusada com o aviso **fronteira fechada no caminho**. No mar vale a [[zona-maritima|zona marítima]].\n\n**Bordas fixas:** a terra de um povo assentado (tribo, chefia, reino) é a soma dos [[territorio-cidade|territórios das suas cidades]]: **não volta a ser de ninguém** e **nunca passa a outro reino por influência**, nem em guerra. Ela só muda de dono junto com uma cidade (conquistada no [[cerco]], cedida na paz, levantada num [[levante]]). Em paz, cada cidade só cresce sobre terra livre. Só os bandos errantes têm bordas que vêm e vão.",
    aliases: ["fronteira fechada", "território"],
  },

  // ---------------- Marinha (Passada B) ----------------
  {
    id: "marinha",
    title: "Marinha",
    category: "marinha",
    summary: "Navios construídos em cidades com porto formam frotas que exploram, transportam, abastecem e lutam no mar.",
    body:
      "Cidades costeiras constroem **navios** na janela da cidade (até 3 na fila). Navios formam [[frota|frotas]], que andam pelo mar como os [[exercito|exércitos]] andam pela terra: exploram a costa, levam tropas e colonos ([[embarcar|embarque]]), carregam [[estoque-frota|estoque]] para abastecer hostes e lutam em [[batalha-naval|batalhas navais]].\n\nOs cinco navios: [[barco-remo|Barco a Remo]], [[barca-carga|Barca de Carga]], [[gale|Galé]], [[gale-grande|Galé Grande]] e [[nau-vela|Nau Mercante à Vela]]. Os de guerra e a Nau exigem um [[estaleiro|Estaleiro]]. Construir custa [[riqueza|Riqueza]], [[bem-madeira|madeira]] e [[mao-de-obra|mão de obra]] (a tripulação); a manutenção é paga todo mês em **madeira** e um pouco de Riqueza, sempre pelo dono, multiplicada pelo setor **marinha** do [[orcamento|Orçamento]].\n\nNo mar há [[desgaste-mar|desgaste]]: lento na costa, rápido em alto mar. Navios no vermelho [[afundar|afundam]].",
    aliases: ["navio", "navios", "naval"],
    see: ["frota", "porto-naval", "zona-maritima"],
  },
  {
    id: "porto-naval",
    title: "Cidades com porto",
    category: "marinha",
    summary: "Só cidades na costa constroem navios; cidades de rio com saída para o mar fazem Barcos a Remo.",
    body:
      "Uma cidade **costeira** pode construir navios. Uma cidade de **rio com saída para o mar** só faz o [[barco-remo|Barco a Remo]], que desce o rio até a costa. [[gale|Galé]], [[gale-grande|Galé Grande]] e [[nau-vela|Nau]] exigem também um [[estaleiro|Estaleiro]] na cidade.\n\nO ícone de **mar** acima de um [[colono|Colono]] avisa se a aldeia nova terá porto.",
    aliases: ["porto de navios", "cidade portuária", "cidade costeira"],
  },
  {
    id: "estaleiro",
    title: "Estaleiro",
    category: "marinha",
    summary: "Instituição de cidade costeira, a partir de Vila, que permite construir Galés, Galés Grandes e Naus.",
    body:
      "Uma **Instituição** construída num [[lotes|lote]] de cidade costeira. Sem ela a cidade só faz [[barco-remo|Barcos a Remo]] e [[barca-carga|Barcas de Carga]]; com ela, também [[gale|Galés]], [[gale-grande|Galés Grandes]] e [[nau-vela|Naus Mercantes]]. Cascos pedem [[bem-madeira|madeira]] e [[bem-piche|piche]].\n\nA IA ergue um Estaleiro no seu porto principal assim que conhece a [[gale|Galé]] e tem Tesouro de sobra, e depois alterna navios de guerra e de carga.",
    aliases: ["estaleiros"],
  },
  {
    id: "barco-remo",
    title: "Barco a Remo",
    category: "marinha",
    summary: "O primeiro barco: explora a costa e os rios e leva pouca gente. Só navega pela costa: não entra em mar aberto.",
    body:
      "Troncos escavados e remos. Pode ser feito em cidade costeira **ou** de rio com saída para o mar, sem Estaleiro. Barato, ótimo para explorar a costa e levar um [[explorador|Explorador]] ou um [[colono|Colono]]. Casco fraco e borda baixa: **só navega pela costa** e não entra em [[desgaste-mar|mar aberto]].\n\nNuma [[frota]], um só Barco a Remo **prende a frota inteira à costa**: uma ordem que exija mar aberto é recusada e o cursor avisa **só pela costa**, como no [[zona-maritima|mar fechado]]. Para cruzar o mar, **separe** o barco (botão ⇱ no cartão da frota) e deixe-o na costa. Ao ser lançado, ele só se junta a outros Barcos a Remo.",
    aliases: ["só pela costa", "barco a remo", "barcos a remo", "barcoRemo", "canoa"],
  },
  {
    id: "barca-carga",
    title: "Barca de Carga",
    category: "marinha",
    summary: "Bojuda e lenta: leva muita gente e muito estoque, quase não luta.",
    body:
      "Feita em qualquer porto, sem Estaleiro. Leva muitos homens e bastante [[estoque-frota|estoque]]: é o navio de abastecer hostes do outro lado do mar. Luta mal; proteja-a com [[gale|Galés]]. Se afundar, a carga vai junto.",
    aliases: ["barca de carga", "barcas de carga", "barcaCarga", "cargueiro"],
  },
  {
    id: "gale",
    title: "Galé",
    category: "marinha",
    summary: "Remos em fileira e esporão: o navio de guerra da costa. Exige Estaleiro.",
    body:
      "Remos em fileiras e esporão na proa; exige [[estaleiro|Estaleiro]]. É o navio de guerra da costa: bom combate, transporte médio, a mais rápida dos navios a remo. Em alto mar se desgasta rápido.",
    aliases: ["galé", "galés"],
  },
  {
    id: "gale-grande",
    title: "Galé Grande",
    category: "marinha",
    summary: "Casco reforçado: a rainha das batalhas no mar. Exige Estaleiro.",
    body:
      "Mais fileiras de remos e casco reforçado; exige [[estaleiro|Estaleiro]]. A rainha das [[batalha-naval|batalhas navais]]: o maior casco e o maior combate, e a manutenção mais cara.",
    aliases: ["galé grande", "galés grandes", "galeGrande"],
  },
  {
    id: "nau-vela",
    title: "Nau Mercante à Vela",
    category: "marinha",
    summary: "Vela e porão fundo: viagens longas, o maior estoque, desgasta pouco no alto mar. Exige Estaleiro.",
    body:
      "O vento empurra o casco: menos remadores, mais carga. Exige [[estaleiro|Estaleiro]]. É o navio mais rápido, leva mais gente e mais [[estoque-frota|estoque]] que qualquer outro e **quase não se desgasta em alto mar**: o navio das travessias longas. Luta pouco. Navios de alto mar de verdade (caravelas) não existem nesta era.",
    aliases: ["nau", "naus", "nau mercante", "nauVela", "veleiro"],
  },
  {
    id: "frota",
    title: "Frota",
    category: "marinha",
    summary: "Um grupo de navios que navega junto; soma combate, transporte e estoque.",
    body:
      "Navios prontos formam uma frota (até 30 navios), como as [[unidades]] formam um [[exercito|exército]]. Ela se move **exatamente como uma hoste**: selecione-a e clique num ponto do mar; aparece a rota (o mesmo traço, as mesmas cores e a flâmula com o tempo de viagem, também no cartão da frota); clique de novo **no destino**, aperte **OK** ou Enter para confirmar (Esc desfaz). **Clicar de novo na frota** cancela o destino: a rota em prévia ou a viagem em curso (a frota para onde está). O **botão direito** no mapa solta a frota. A frota anda no ritmo do navio mais lento. Dá para **juntar** frotas a até 40 km (botão Juntar no cartão), **separar** um navio numa frota nova (⇱) e **dissolver** navio por navio. Se houver um [[barco-remo|Barco a Remo]] na frota, ela toda só navega pela costa.\n\nA frota **soma** a capacidade de transporte e de [[estoque-frota|estoque]] dos navios. Cada navio tem **casco** (a vida dele) e a frota tem a sua barra de [[desgaste-mar|desgaste]]. Frotas aparecem no [[painel-unidades|painel de unidades]] e nos grupos.",
    aliases: ["frotas", "esquadra"],
  },
  {
    id: "desgaste-mar",
    title: "Desgaste no mar",
    category: "marinha",
    summary: "O casco se gasta no mar: devagar na costa (até ~80 km), depressa em alto mar. No vermelho, navios afundam.",
    body:
      "Todo dia no mar o **casco** se gasta: devagar na **costa** (até ~80 km de terra), depressa em **alto mar** (a [[nau-vela|Nau à Vela]] muito menos). Parada num porto amigo, a frota não se gasta.\n\nA barra da frota fica **amarela** em alto mar, depois de 120 dias longe de um porto amigo, com o orçamento da marinha apertado ou com a tropa embarcada sem comida. Fica **vermelha** se a madeira da manutenção não foi paga, se o orçamento da marinha foi cortado ou depois de 240 dias longe de porto: aí o casco se gasta em dobro e navios com menos da metade do casco podem [[afundar|afundar]] a qualquer dia.\n\nCom a barra **verde**, num porto amigo, o casco se [[reparo|repara]]. Passe o mouse no ícone da frota para ver o motivo.",
    aliases: ["desgaste no mar", "desgaste naval", "alto mar"],
  },
  {
    id: "reparo",
    title: "Reparo do casco",
    category: "marinha",
    summary: "Com a barra verde, parada a até ~40 km de uma cidade sua, aliada ou com portos compartilhados, a frota recupera 5% do casco por dia.",
    body:
      "Navios recuperam o casco **só com a barra verde**, **parados** a até ~40 km de uma cidade **sua**, de um [[alianca|aliado]] ou de um reino com quem você tem [[portos-compartilhados|portos compartilhados]]: cerca de **5% do casco por dia**. Longe de portos amigos o casco só cai.",
    aliases: ["reparar", "consertar", "casco"],
  },
  {
    id: "afundar",
    title: "Naufrágio",
    category: "marinha",
    summary: "Navios sem casco, ou no vermelho com o casco abaixo da metade, afundam de vez, levando tropa e carga além da capacidade.",
    body:
      "Um navio afunda quando o casco chega a zero, em [[desgaste-mar|desgaste]] ou em [[batalha-naval|batalha]], e no **vermelho** um navio com menos da metade do casco pode ir ao fundo a qualquer dia. **Não há feridos no mar:** navios afundados não voltam.\n\nA frota perde a capacidade daquele navio: a tropa embarcada e o [[estoque-frota|estoque]] que não cabem mais nos navios restantes se perdem. Se o último navio afunda, a frota inteira se perde com quem estiver a bordo.",
    aliases: ["afundar", "naufrágio", "afundado"],
  },
  {
    id: "estoque-frota",
    title: "Estoque da frota",
    category: "marinha",
    summary: "Bens carregados a bordo; a tropa embarcada e as hostes a até ~40 km de uma frota sua ou aliada comem dele.",
    body:
      "Com a frota a até ~40 km de uma cidade **sua**, o cartão da frota deixa **carregar** bens do [[celeiro]] dessa cidade ou **descarregar** de volta. A capacidade é a soma dos navios ([[nau-vela|Nau]] e [[barca-carga|Barca de Carga]] levam mais).\n\nComida (grão, peixe, gado, frutas) alimenta primeiro a tropa embarcada; depois, as hostes de terra a até **~40 km** de uma frota sua ou aliada se abastecem dela como de uma cidade. Um pequeno ícone sobre a frota mostra o nível: **vermelho** é crítico. Assim um exército vive do mar numa costa estrangeira.",
    aliases: ["estoque da frota", "carregar", "descarregar", "abastecer pelo mar", "suprimento naval"],
  },
  {
    id: "embarcar",
    title: "Embarcar e desembarcar",
    category: "marinha",
    summary: "Uma hoste a até ~30 km de uma frota sua na costa sobe a bordo; o botão mostra quantos sobem e quantos ficam.",
    body:
      "Tropas a pé **não entram no mar sozinhas**: uma rota de terra nunca passa pela água, e um destino do outro lado do mar é recusado. Para atravessar, leve a hoste até a costa, a até **~30 km** de uma [[frota]] sua, e use **Embarcar**: o botão mostra \"sobem X · ficam Y\", porque só sobe quem cabe na capacidade de transporte. [[colono|Colonos]] e [[explorador|Exploradores]] também embarcam.\n\nPara **Desembarcar**, aponte um ponto em terra perto da costa: a frota navega até lá e a tropa desce. Quem está a bordo come do [[estoque-frota|estoque]] e afunda junto se o navio [[afundar|afundar]].",
    aliases: ["embarque", "desembarcar", "desembarque", "transporte", "travessia"],
  },
  {
    id: "zona-maritima",
    title: "Zona marítima",
    category: "marinha",
    summary: "O mar a até ~60 km da costa de um reino é dele: navios alheios não entram sem guerra, tratado ou aliança.",
    body:
      "Cada reino tem uma faixa de mar invisível ao longo da sua costa (até **~60 km**). Navios de fora não entram nela, como nas [[fronteiras]] de terra, a não ser em [[guerra]], com [[fronteiras-abertas|fronteiras abertas]], [[alianca|aliança]] ou [[portos-compartilhados|portos compartilhados]]. Uma rota que cruza águas fechadas é recusada e o cursor avisa **mar fechado**. Do mesmo jeito, uma frota com [[barco-remo|Barco a Remo]] que tente o mar aberto é recusada com o aviso **só pela costa**.",
    aliases: ["zona marítima", "mar fechado", "águas territoriais"],
  },
  {
    id: "portos-compartilhados",
    title: "Portos compartilhados",
    category: "marinha",
    summary: "Tratado: as frotas de cada lado entram na zona marítima do outro e se reparam nos portos dele.",
    body:
      "Um [[tratados|tratado]] mútuo, mais fácil que fronteiras abertas ([[relutancia|relutância]] 20). As frotas de cada lado podem entrar na [[zona-maritima|zona marítima]] do outro e [[reparo|reparar o casco]] perto das cidades dele. Proponha pelo [[cartao-diplomatico|cartão diplomático]]; a IA também propõe. Romper custa −10 de relação.",
    aliases: ["portos compartilhados", "portshare", "compartilhar portos"],
  },
  {
    id: "batalha-naval",
    title: "Batalha naval",
    category: "marinha",
    summary: "Frotas inimigas a até ~20 km lutam todo dia; combate e casco decidem; a mais fraca foge para o porto.",
    body:
      "Quando frotas em [[guerra]] chegam a ~20 km uma da outra, lutam todo dia: o dano que cada lado causa cresce com o **combate** somado dos navios, e o **casco** o absorve. Quando um lado fica com menos de um terço da força do outro, foge para o porto. [[gale|Galés]] e [[gale-grande|Galés Grandes]] são feitas para isso; transportes lutam mal. Navios perdidos [[afundar|afundam]] com a carga e a tropa.",
    aliases: ["batalha no mar", "combate naval"],
  },

  // ---------------- Diplomacia ----------------
  {
    id: "diplomacia",
    title: "Diplomacia",
    category: "diplomacia",
    summary: "Relações de −100 a +100, tratados, alianças e guerra, no cartão de cada reino.",
    body:
      "Todo povo faz diplomacia: reinos, tribos e **bandos** recebem enviados, assinam [[tratados]] (inclusive aliança e [[tratados-comerciais|comércio]]) e vão à [[guerra]]. Só um povo que vocês ainda não conhecem fica fechado (o cartão diz o motivo). Cada par de povos tem [[relacoes|relações]] de −100 a +100. Pelo [[cartao-diplomatico|cartão diplomático]] você melhora relações, propõe [[tratados]], forma [[alianca|alianças]] e declara [[guerra]]. A IA tem interesses próprios (vizinhança, rivalidade, fé, cultura, poder) e muda as relações sozinha. Tudo o que está em andamento (guerras, pactos, tratados, relações mudando) aparece no [[painel-diplomacia|painel de diplomacia]], no canto superior direito.",
  },
  {
    id: "relacoes",
    title: "Relações",
    category: "diplomacia",
    summary: "De −100 a +100 entre cada par de reinos; decidem se um tratado é aceito.",
    body:
      "Sobem com presentes, tratados, casamentos e a ação **Melhorar relações** (um enviado: +3 por mês durante 24 meses, um por reino); caem com guerras (−60 ao declarar), disputas de fronteira, recusas (−5 por proposta recusada, −30 por chamado de aliado recusado) e rivalidade, e voltam devagar (1 por mês) ao nível natural do par. Entrar na guerra de um aliado dá +15. Um reino só aceita um tratado se relação + interesse vencer a [[relutancia|relutância]].",
    aliases: ["relação", "melhorar relações"],
  },
  {
    id: "relutancia",
    title: "Relutância",
    category: "diplomacia",
    body:
      "A trava dos [[tratados]]: cada tipo exige uma soma mínima de [[relacoes|relação]] e interesse. **Compartilhar mapas 5**, **portos compartilhados 20**, **fronteiras abertas 25**, **aliança 50** (e ninguém tem mais de 3 aliados). Uma proposta recusada só pode ser repetida depois de um ano.",
  },
  {
    id: "tratados",
    title: "Tratados",
    category: "diplomacia",
    body:
      "Acordos entre dois povos (bandos e tribos também): [[compartilhar-mapas|compartilhar mapas]], [[fronteiras-abertas|fronteiras abertas]], [[alianca|aliança]], [[portos-compartilhados|portos compartilhados]] e [[tratados-comerciais|comércio]]. Assinar um tratado revela o território do outro reino. Romper custa relação: mapas −5, portos −10, fronteiras −15, aliança −35.",
    aliases: ["tratado", "romper tratado"],
  },
  {
    id: "compartilhar-mapas",
    title: "Compartilhar mapas",
    category: "diplomacia",
    body: "Os dois povos **juntam os mapas**: cada um passa a conhecer as terras que o outro já descobriu. A troca acontece na assinatura e de novo **uma vez por ano** enquanto o tratado durar, então o que um descobre depois também chega ao outro.\n\n**Para você:** o [[nevoa|mar de nuvens]] se abre sobre as terras que o parceiro conhece (em blocos de ~150 km), além do território dele. **Para a IA:** ela ganha as terras que você já revelou.\n\n**A IA dá valor ao mapa:** cada povo da IA tem o seu **mapa conhecido** (em blocos de ~150 km): o que suas cidades, terras, unidades e [[explorador|exploradores]] já viram. É nesse mapa que ela escolhe onde [[colono|colonizar]]. Por isso um povo aceita e propõe compartilhar mapas com mais gosto quando o outro conhece terras que ele não conhece (até **+10** na soma de relação e interesse do tratado). Quem já sabe tudo o que você sabe não ganha nada com a troca.",
  },
  {
    id: "fronteiras-abertas",
    title: "Fronteiras abertas",
    category: "diplomacia",
    body:
      "Tratado mútuo: as unidades de cada lado podem atravessar e se reabastecer no território do outro ([[suprimento]]).",
    aliases: ["fronteiras abertas"],
  },
  {
    id: "alianca",
    title: "Aliança",
    category: "diplomacia",
    summary: "Aliados são chamados para guerras defensivas e ofensivas e precisam aceitar; recusar custa relação.",
    body:
      "O tratado mais forte. Quando um aliado entra em guerra, **defensiva ou ofensiva**, ele chama os aliados; cada um precisa **aceitar** o chamado, e recusar custa cerca de −30 de [[relacoes|relação]]. Você também é chamado e decide. Aliados abrem as fronteiras um ao outro (e os portos, para [[reparo]]). No máximo **3** alianças por reino. Cidades aliadas têm placa azul no mapa; inimigas, vermelha.",
    aliases: ["aliado", "aliados", "chamar aliados"],
  },
  {
    id: "cartao-diplomatico",
    title: "Cartão diplomático",
    category: "diplomacia",
    body:
      "Clique no território ou numa cidade de outro reino para abrir o cartão dele, o único cartão de um reino estrangeiro: bandeira, nome, estágio, gente, cidades, posição no [[ranking]], capital, povo e língua, terras, os botões **Ir à capital** e **Crônica**, a [[relacoes|relação]], os [[tratados]] em vigor, a [[alianca|aliança]], a [[guerra]] e a ação Melhorar relações. Veja [[clicar-no-mapa|Clicar no mapa]].",
  },
  {
    id: "ranking",
    title: "Ranking de potências",
    category: "diplomacia",
    summary: "Pontuação mensal de cada reino; 1–10 ouro, 11–32 prata, 33+ bronze.",
    body:
      "Todo mês cada reino recebe uma pontuação que soma exército, marinha, Ideias, [[padrao-de-vida|padrão de vida]], área, população e economia. **1º–10º: ouro** (grandes potências), **11º–32º: prata**, **33º em diante: bronze**. Sua posição aparece no [[cartao-reino|cartão do reino]]. Reinos ainda não descobertos aparecem como \"?\".",
    aliases: ["potências", "posição", "classificação"],
  },
];

// ---------------- generated: unit and ship numbers (always match war/units.ts) ----------------

/** Unit kind (sim key) → entry id. Ships are listed even before navy-core adds them to UNIT_DEFS. */
const UNIT_ENTRY: Record<string, string> = {
  guerreiros: "guerreiros",
  lanceiros: "lanceiros",
  arqueiros: "arqueiros",
  cavaleiros: "cavaleiros",
  colono: "colono",
  explorador: "explorador",
  falange: "falange",
  carroDeGuerra: "carro-de-guerra",
  cavalariaPesada: "cavalaria-pesada",
  arqueirosCompostos: "arqueiros-compostos",
  arqueirosMontados: "arqueiros-montados",
  barcoRemo: "barco-remo",
  barcaCarga: "barca-carga",
  gale: "gale",
  galeGrande: "gale-grande",
  nauVela: "nau-vela",
};

function fmt(n: number): string {
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

/** Ideas that gate a unit or ship kind (from the Ideas catalog, so it always matches research). */
function ideasFor(kinds: readonly string[]): string[] {
  const out: string[] = [];
  for (const i of IDEAS) for (const u of i.unlocks ?? []) if (kinds.includes(u.kind) && !out.includes(i.name)) out.push(i.name);
  return out;
}

function unitStats(def: UnitDef): string {
  const parts: string[] = [`${fmt(def.men)} homens`, `${fmt(def.days)} dias de obra`, `${fmt(def.riqueza)} de Riqueza`];
  if (def.mao) parts.push(`${fmt(def.mao)} de mão de obra`);
  if (def.popCost) parts.push(`${fmt(def.popCost)} pessoas da cidade`);
  if (def.upkeepMonth) parts.push(`soldo ${fmt(def.upkeepMonth)}/mês`);
  if (def.foodMonth) parts.push(`come ${fmt(def.foodMonth)}/mês`);
  parts.push(`visão ${fmt(def.visionKm)} km`);
  const stage = SETTLEMENT_STAGE_LABEL[def.minStage];
  if (stage) parts.push(`exige ${stage} ou maior`);
  if (!def.military) parts.push("não conta no limite de suprimento");
  const ideas = ideasFor([def.kind]);
  if (ideas.length) parts.push(`Ideia: ${ideas.join(", ")}`);
  return `**Números:** ${parts.join(" · ")}.`;
}

function pct(x: number): string {
  return `${fmt(x * 100)}%`;
}

function shipStats(d: ShipDef): string {
  const parts: string[] = [
    `casco ${fmt(d.hull)}`,
    `combate ${fmt(d.combat)}`,
    `transporte ${fmt(d.transport)} homens`,
    `estoque ${fmt(d.stock)}`,
    `${fmt(d.kmDay)} km/dia`,
    `desgaste ${pct(d.wearCoast)}/dia na costa, ${pct(d.wearOpen)}/dia em alto mar`,
    `custa ${fmt(d.riqueza)} de Riqueza, ${fmt(d.madeira)} de madeira e ${fmt(d.mao)} de mão de obra`,
    `${fmt(d.days)} dias de obra`,
    `manutenção ${fmt(d.woodMonth)} de madeira e ${fmt(d.riquezaMonth)} de Riqueza/mês`,
    d.shipyard ? "exige Estaleiro" : d.river ? "porto ou rio com saída para o mar" : "qualquer porto",
  ];
  const ideas = ideasFor([d.kind, SHIP_IDEA[d.kind]]);
  if (ideas.length) parts.push(`Ideia: ${ideas.join(", ")}`);
  return `**Números:** ${parts.join(" · ")}.`;
}

function appendStats(kind: string, text: string, blurb: string): void {
  const id = UNIT_ENTRY[kind];
  const e = id ? HAND.find((x) => x.id === id) : undefined;
  if (!e) return;
  e.body = `${e.body}\n\n${text}`;
  if (!e.summary && blurb) e.summary = blurb;
}

for (const def of Object.values(UNIT_DEFS) as UnitDef[]) appendStats(def.kind, unitStats(def), def.blurb);
for (const d of Object.values(SHIP_DEFS) as ShipDef[]) appendStats(d.kind, shipStats(d), d.blurb);

/** Entry id of a unit or ship kind (sim key, e.g. "galeGrande" → "gale-grande"). */
export function unitEntryId(kind: string): string | undefined {
  return UNIT_ENTRY[kind];
}

// ---------------- generated: goods, buildings, Ideas ----------------

const GROUP_LABEL: Record<string, string> = {
  sustento: "Sustento",
  materiais: "Materiais",
  metais: "Metais",
  estrategicos: "Estratégicos",
  oficina: "Oficina",
  luxo: "Luxo",
};

const GOOD_USE: Record<string, string> = {
  grao: "A base de tudo: alimenta camponeses e exércitos; vira pão no Moinho.",
  peixe: "Comida da costa e dos rios.",
  gado: "Carne e couro; conforto para as camadas.",
  frutas: "Comida e matéria do vinho.",
  sal: "Conserva a comida; cesta de sobrevivência.",
  madeira: "Obras, móveis, carvão e barcos. Vem dos Lenhadores (Mata); o 1º nível sai só com obra e Riqueza.",
  pedra: "Obras, muralhas e ferramentas de pedra. Vem da Pedreira (Rocha: morros, deserto, escarpas); o 1º nível sai só com obra e Riqueza.",
  argila: "Vira cerâmica na Olaria. Vem do Barreiro (Barro: rios e pântanos).",
  la: "Vira tecidos.",
  linho: "Vira tecidos e papel.",
  cobre: "Com estanho, vira bronze.",
  estanho: "Raríssimo (poucas jazidas no mundo). Sem ele não há bronze: cortar as Rotas do Estanho enfraquece exércitos.",
  ferro: "Armas e ferramentas da era do Ferro; o exército consome.",
  ouro: "Joias e riqueza dos letrados.",
  cavalos: "Exigidos pelos Cavaleiros; nascem na estepe.",
  piche: "Combustível das fundições e calafeto dos barcos.",
  bronze: "Armas e ferramentas antes do ferro.",
  ferramentas: "Aceleram obras e aumentam a eficiência (até ~+50%). Toda obra do nível 2 em diante pede ferramentas: toda cidade lasca algumas em casa (pedra + madeira ou osso, até 12 no celeiro) e a Ferraria (Pedra e osso: pedra + madeira ou gado) faz mais; o 1º nível dela não pede ferramentas.",
  armas: "Equipam as unidades; sem elas o exército perde qualidade.",
  moveis: "Conforto dos artesãos e letrados.",
  tecidos: "Roupa: cesta de todas as camadas.",
  ceramica: "Potes e telhas; conforto básico.",
  pao: "Comida melhor que o grão cru.",
  vinho: "Conforto e festa.",
  papel: "Escolas e letrados.",
  incenso: "Queimado nos templos, vira Fé.",
  seda: "Luxo dos letrados.",
  tinturas: "Luxo e tecidos finos.",
  joias: "O luxo mais caro.",
  especiarias: "Luxo da mesa; movem caravanas longas.",
};

const GOOD_ENTRIES: CodexEntry[] = GOODS_UI.map((g) => ({
  id: `bem-${g.key}`,
  title: g.name,
  category: "bens" as const,
  summary: `${GROUP_LABEL[g.group] ?? g.group} · preço base ${g.basePrice.toLocaleString("pt-BR")}. ${GOOD_USE[g.key] ?? ""}`.trim(),
  body: `Grupo ${GROUP_LABEL[g.group] ?? g.group}, preço base ${g.basePrice.toLocaleString("pt-BR")} de [[riqueza|Riqueza]] (o preço real depende da [[feiras|Feira]]). ${GOOD_USE[g.key] ?? ""}\n\nVeja também [[bens|Bens]] e [[impostos|alíquota por bem]].`,
  aliases: [g.key, g.name.toLowerCase()],
}));

const BUILDING_ENTRIES: CodexEntry[] = BUILDINGS_UI.map((b) => {
  const methods = b.methods.map((m) => (m.idea ? `${m.name} (Ideia)` : m.name)).join(", ");
  return {
    id: `obra-${b.key}`,
    title: b.name,
    category: "construcoes" as const,
    summary: `${KIND_LABEL[b.kind]} · ${b.source}. Métodos: ${methods}.`,
    body: `${KIND_LABEL[b.kind]} construída num [[lotes|lote]] da cidade (${b.source}).\n\nMétodos: ${methods}. Métodos marcados com (Ideia) exigem [[pesquisa|pesquisa]]; veja [[metodos|Métodos de produção]].`,
    aliases: [b.key, b.name.toLowerCase()],
  };
});

function ideaBody(i: (typeof IDEAS)[number]): string {
  const needs = i.needs.map((n) => IDEAS[n]?.name).filter(Boolean);
  const parts = [i.blurb];
  parts.push(
    `Tipo: ${IDEA_KIND_LABEL[i.kind] ?? i.kind}. ${needs.length ? `Pré-requisitos: ${needs.join(", ")}.` : "Sem pré-requisitos."}`,
  );
  const ef: string[] = [];
  const e = i.effect;
  if (e.growth) ef.push(`crescimento +${Math.round(e.growth * 100)}%`);
  if (e.quality) ef.push(`qualidade do exército +${Math.round(e.quality * 100)}%`);
  if (e.loyalty) ef.push(`lealdade +${e.loyalty.toLocaleString("pt-BR")}/ano`);
  if (e.lume) ef.push(`Lume +${Math.round(e.lume * 100)}%`);
  if (e.march) ef.push(`marcha +${Math.round(e.march * 100)}%`);
  if (e.reach) ef.push(`difusão +${Math.round(e.reach * 100)}%`);
  if (ef.length) parts.push(`Efeitos: ${ef.join(", ")}.`);
  if (i.unlocks?.length) parts.push(`Libera: ${i.unlocks.map((u) => u.name).join(", ")}.`);
  parts.push("Veja [[pesquisa|Pesquisa e Ideias]].");
  return parts.join("\n\n");
}

const IDEA_ENTRIES: CodexEntry[] = IDEAS.map((i) => ({
  id: `ideia-${i.key}`,
  title: i.name,
  category: "pesquisa" as const,
  summary: i.blurb,
  body: ideaBody(i),
  aliases: [i.name.toLowerCase()],
}));

/** Every entry: hand-written first, then generated goods, buildings and Ideas. */
export const ENTRIES: readonly CodexEntry[] = [...HAND, ...GOOD_ENTRIES, ...BUILDING_ENTRIES, ...IDEA_ENTRIES];

const BY_ID = new Map<string, CodexEntry>();
const BY_ALIAS = new Map<string, CodexEntry>();
for (const e of ENTRIES) {
  BY_ID.set(e.id, e);
  // First title wins (hand-written before generated: the ship "Galé" before the Idea "Galé").
  const k = normalize(e.title);
  if (!BY_ALIAS.has(k)) BY_ALIAS.set(k, e);
}
// Aliases of hand-written entries win over generated ones (e.g. "cobre" the Idea vs the good: good first).
for (const e of ENTRIES) {
  for (const a of e.aliases ?? []) {
    const k = normalize(a);
    if (!BY_ALIAS.has(k)) BY_ALIAS.set(k, e);
  }
}

/** Lowercase, no accents, trimmed: "Riqueza" == "riqueza", "Mão de obra" == "mao de obra". */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function getEntry(id: string): CodexEntry | undefined {
  return BY_ID.get(id);
}

/** Finds an entry by id, title or alias (accent/case-insensitive). */
export function resolveTerm(term: string): CodexEntry | undefined {
  return BY_ID.get(term) ?? BY_ALIAS.get(normalize(term)) ?? BY_ID.get(normalize(term).replace(/\s+/g, "-"));
}

/** Tooltip text of an entry. */
export function tipSummary(e: CodexEntry): string {
  return e.summary ?? e.body.split(/\n\s*\n/)[0];
}

/** Plain text (no link markup) for search. */
export function plainText(s: string): string {
  return s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, id: string, label?: string) => label ?? id).replace(/\*\*/g, "");
}

/** Entry id of a good by its numeric GoodId (for other owners' tooltips). */
export function goodEntryId(good: number): string | undefined {
  const g = GOODS_UI[good];
  return g ? `bem-${g.key}` : undefined;
}

/** Entry id of a building by its numeric id. */
export function buildingEntryId(building: number): string | undefined {
  const b = BUILDINGS_UI.find((x) => x.id === building);
  return b ? `obra-${b.key}` : undefined;
}

/** Entry id of an Idea by its index. */
export function ideaEntryId(idea: number): string | undefined {
  const i = IDEAS[idea];
  return i ? `ideia-${i.key}` : undefined;
}

/** Entries that link to `id` (for "Citado em"). */
export function backlinks(id: string): CodexEntry[] {
  const needle = `[[${id}`;
  return ENTRIES.filter((e) => e.id !== id && (e.body.includes(`${needle}]]`) || e.body.includes(`${needle}|`)));
}
