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
      "O Astrolábio controla o tempo. O centro pausa (vira um eclipse); o **arco das cinco luas** escolhe a velocidade: 1 dia/s, 1 semana/s, 1 mês/s, 1 estação/s e 1 ano/s. O anel mostra as estações e o ritmo real da simulação.\n\nTeclado: Espaço pausa, 1–5 escolhe a lua, +/− acelera ou freia. Ordens funcionam com o jogo pausado. Toque longo (ou clique direito) abre as [[leis-do-tempo|Leis do Tempo]].",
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
      "Balões que surgem à direita do [[cartao-reino|cartão do reino]]. Clique para abrir o modal de decisão ou voar até o lugar. Tudo fica registrado na [[cronica|Crônica]].",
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
      "Tecla M troca a leitura do mapa: Político, Culturas, Fé, [[recursos|Recursos]], [[feiras|Feiras]], Prosperidade e Instrução. Cada modo pinta a maquete com outra informação.",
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
      "No canto superior direito: todos os seus [[exercito|exércitos]] e [[unidades]] numa lista rolável, cada um com a [[desgaste|barra de desgaste]]. Arraste para criar **grupos** com ícone e cor. Clique para selecionar e voar até eles.",
  },
  {
    id: "camera",
    title: "Câmera e zoom",
    category: "tempo",
    body:
      "Arraste para mover, roda do mouse para o zoom. Cidades e construções têm tamanho fixo no mundo; só a vegetação muda com o zoom. Clicar num aviso, numa unidade ou num reino faz a câmera voar até lá.",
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
      "As regiões mais selvagens do mundo: grandes florestas tropicais, taiga e o [[saara-verde|Saara Verde]]. Difíceis de colonizar, cheias de [[rascunhos|Rascunhos]].",
  },
  {
    id: "rascunhos",
    title: "Rascunhos",
    category: "mundo",
    summary: "Criaturas que a Iomar esboçou e nunca terminou; bloqueiam a colonização.",
    body:
      "Criaturas que a [[iomar|Iomar]] esboçou e nunca terminou, iluminuras que fugiram da margem: Serpe-Abissal, Colosso de Basalto, Vurme Ígneo, Lobos-Tormenta, Ilhamar. Atacam caravanas e bloqueiam a colonização. Podem ser mortos (dá [[legado|Legado]], mas a região perde Lume), domados ou deixados em paz.",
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
      "Todo povo passa por estágios: **Bando**, **Tribo** (1–4 aldeias, 2 mil+ pessoas), **Chefia** (3+ assentamentos, 20 mil pessoas, líder com prestígio), **Reino** (uma vila de 5 mil+, 8+ assentamentos, escrita) e **Império** (1 milhão de pessoas e 2+ culturas ou 3+ reinos súditos). O estágio libera mais [[lotes]] e títulos de Estado.",
    aliases: ["estágio", "bando", "tribo", "chefia", "império"],
  },
  {
    id: "nascimentos",
    title: "Como nascem os povos",
    category: "mundo",
    body:
      "Nove formas de nascer: êxodo de um bando superpovoado, união tribal, federação contra um hegemon, casamento e união pessoal, independência de colônia, guerra civil de sucessão, colapso em sucessoras, conquista da estepe e senhor da guerra. Mais os nascimentos mágicos (Revolta do Profeta, União por Mandato, Cisma, Crepúsculo de um Nume). E [[povos-que-chegam|povos novos chegam]] o tempo todo.",
  },
  {
    id: "povos-que-chegam",
    title: "Povos que chegam",
    category: "mundo",
    body:
      "Durante toda a Era novos bandos surgem nas terras livres perto das fronteiras e procuram onde se assentar. Ou entram no seu reino pela borda, trazendo uma minoria cultural (e pressão por [[lealdade|separação]]), ou fundam um povo novo vizinho. No Ano 0 param de surgir.",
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
      "Cada reino tem bandeira hereditária: divisões, ordinários, bordas, brasões e centenas de cargas (animais, plantas, astros, ferramentas, arquitetura). Rebeldes invertem as cores; uniões esquartejam; colônias levam a mãe no cantão.",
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
      "Sobre as cidades conhecidas aparece uma placa com a [[bandeiras|bandeira]], o nome e a população (uma coroa marca as capitais). Pergaminho: neutra. Filete dourado: sua. **Azul**: de um [[alianca|aliado]]. **Vermelha** e pulsando: de quem está em [[guerra]] com você. As placas têm tamanho fixo na tela e só aparecem em terra já revelada pela [[nevoa|névoa]].",
    aliases: ["placa", "placas de cidade", "nameplates"],
  },
  {
    id: "nevoa",
    title: "Mar de nuvens (névoa)",
    category: "mundo",
    summary: "O que ninguém do seu reino viu fica coberto de nuvens.",
    body:
      "O mundo que você ainda não conhece fica sob um mar de nuvens. Suas [[unidades]] revelam o terreno em volta; o [[explorador|Explorador]] enxerga muito mais longe. Um [[tratados|tratado]] ou uma guerra com um reino revela todo o território dele, e o tratado de [[compartilhar-mapas|compartilhar mapas]] troca o que cada um conhece.\n\nReinos não descobertos não aparecem nas listas; no [[ranking]] surgem como \"?\" e \"Desconhecida\".",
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
      "Acampamento (200), Aldeia (1 mil), Vila (5 mil), Cidade (20 mil) e Grande Cidade (80 mil). Crescem conforme a comida da área em volta e o [[padrao-de-vida|padrão de vida]]. Cada um tem [[lotes]], um [[celeiro]], uma [[feiras|Feira]] e um limite de [[suprimento]]. Clique numa cidade para abrir a **janela da cidade** com tudo: informações, lotes, camadas, celeiro, construir unidades e foco.",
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
    summary: "Por cidade: sobe com legitimidade, guarnição e estradas; cai com distância, cultura e impostos.",
    body:
      "Cada assentamento tem lealdade. Sobe com a legitimidade do governante, guarnição e ligação por estrada; cai com a distância da capital, a diferença de cultura, a sobreextensão, o cansaço de guerra e os [[impostos]]. Abaixo de 25 por 5 anos a região pode se separar; antes disso o mapa mostra um brilho de inquietação.",
    aliases: ["revolta", "secessão"],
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
      "A janela da economia: Estoque, Produção (com cadeia), Mercado (preços, oferta × demanda), [[impostos|Impostos]], População e Instrução, [[orcamento|Orçamento]] e [[tratados-comerciais|Tratados]]. Tem gráficos de histórico de tudo.",
    aliases: ["livro de contas", "ledger"],
  },
  {
    id: "orcamento",
    title: "Orçamento",
    category: "economia",
    summary: "Entradas e saídas do Tesouro, e o nível de gasto de cada setor do Estado.",
    body:
      "Mostra todas as entradas e saídas do [[tesouro|Tesouro]] mês a mês. Desde a M5 tem **controles por setor** (0–100%, padrão 60%):\n\n**Exército** e **marinha**: abaixo de 30% → barra [[desgaste|vermelha]] (perdas lentas), abaixo de 50% → amarela, a partir de 50% → verde (o padrão de 60% já é verde). **Construção**: ritmo das obras. **Educação**: [[instrucao|Instrução]] e [[pesquisa]]. **Corte**: gastos da corte.",
    aliases: ["orçamento", "setores", "soldo"],
  },
  {
    id: "impostos",
    title: "Impostos",
    category: "economia",
    summary: "Por cabeça, sobre comércio, sobre produção, e uma alíquota por bem (−500% a +500%).",
    body:
      "Três impostos gerais: **por cabeça** (por [[camadas|camada]]), **sobre comércio** e **sobre produção**. E uma **alíquota por bem**, de −500% a +500%: positiva funciona como imposto sobre a venda; negativa é um **incentivo** pago ao produtor (cortado se o [[tesouro|Tesouro]] estiver no vermelho). Impostos altos derrubam a [[lealdade]].",
    aliases: ["imposto", "alíquota", "incentivo"],
  },
  {
    id: "feiras",
    title: "Feiras",
    category: "economia",
    summary: "Regiões de mercado ligadas por rios, estradas e costa, cada uma com seus preços.",
    body:
      "Regiões de mercado formadas pela ligação de rios, estradas e costa. Cada Feira tem preço próprio por bem, de oferta e demanda. Mercadores e caravanas movem bens entre Feiras pela diferença de preço; guerras fecham rotas e [[rascunhos|Rascunhos]] atacam caravanas. Veja o modo de mapa Feiras.",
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
      "Jazidas nascem da Terra real (bioma, relevo, rios, costa, latitude) e da [[seed]]: cobre e ferro nas cordilheiras, **estanho raríssimo**, cavalos na estepe, sal, incenso. Algumas só aparecem com Ideias; minas se esgotam. Uma construção de **Extração** precisa de uma jazida no raio da cidade. Passe o mouse num depósito do mapa para ver o nome.",
    aliases: ["jazida", "jazidas", "depósito", "depósitos", "recurso"],
  },
  {
    id: "lotes",
    title: "Lotes e construções",
    category: "economia",
    summary: "Espaços de obra de cada cidade: Extração, Oficinas e Instituições.",
    body:
      "Cada cidade tem lotes (mais com o [[estagios|estágio]]). Neles se constroem **Extração** (ligada a uma [[recursos|jazida]]), **Oficinas** (transformam bens) e **Instituições** (Escola, Templo, Armazém, Mercado, Porto, Estrada). Obras consomem pedra, madeira, ferramentas e [[mao-de-obra|mão de obra]]; o ritmo depende das ferramentas e do setor de construção do [[orcamento|Orçamento]]. Artesãos e letrados com poupança também constroem sozinhos.",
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
      "Cada cidade guarda comida no celeiro; sem celeiro, a comida estraga. O estoque do reino e o [[tesouro|Tesouro]] aparecem no [[livro-de-contas|Livro de Contas]]. Exércitos em marcha comem do estoque.",
    aliases: ["estoque", "comida"],
  },
  {
    id: "tratados-comerciais",
    title: "Tratados comerciais",
    category: "economia",
    body:
      "Contratos entre reinos: um bem, quantidade por mês, preço e duração. Você propõe ou a IA manda a carta. Ficam na aba Tratados do [[livro-de-contas|Livro de Contas]].",
    aliases: ["tratado comercial", "contrato"],
  },

  // ---------------- Pesquisa ----------------
  {
    id: "pesquisa",
    title: "Pesquisa e Ideias",
    category: "pesquisa",
    summary: "Escolha a próxima Ideia na árvore; letrados e Instrução geram os pontos.",
    body:
      "As Ideias formam uma **árvore de pesquisa**: você pesquisa qualquer Ideia cujos pré-requisitos já tenha, esteja onde estiver. Os pontos por mês vêm dos [[camadas|letrados]], da [[instrucao|Instrução]] e do setor de educação do [[orcamento|Orçamento]].\n\nAs Ideias ainda se espalham pelo mapa como **frentes brilhantes**: quando a frente de uma Ideia chega pelos vizinhos, ela fica até ~75% mais barata para você ([[difusao|bônus de difusão]]). Ideias liberam [[metodos|métodos de produção]] e tipos de [[unidades|unidade]].",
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
      "Declare guerra pelo [[cartao-diplomatico|cartão diplomático]] de um reino. Os [[alianca|aliados]] dos dois lados são chamados e decidem se entram. Guerra revela todo o território do inimigo e abre a fronteira dele para os seus [[exercito|exércitos]].\n\nVença [[batalhas]], tome cidades em [[cerco|cercos]] e negocie a paz. O cansaço de guerra pesa na [[lealdade]].",
    aliases: ["declarar guerra", "paz", "inimigo"],
  },
  {
    id: "exercito",
    title: "Exércitos",
    category: "guerra",
    summary: "Um grupo de unidades que marcha junto; existe até morrer ou ser dissolvido.",
    body:
      "Um exército é um grupo de [[unidades]]. Selecione e clique no destino: aparece a rota com tempo de viagem e trechos coloridos (desgaste em vermelho, travessia de rio em âmbar). Clique de novo para confirmar.\n\nDá para **separar** unidades num exército novo, **juntar** exércitos no mesmo lugar e **dissolver** unidade por unidade. Marcha: ~15–25 km/dia, mais rápido em estradas e sobre os [[veios|Veios]]. Não se entra em território fechado ([[fronteiras]]).",
    aliases: ["exércitos", "hoste", "marcha", "separar", "juntar", "dissolver"],
  },
  {
    id: "batalhas",
    title: "Batalhas",
    category: "guerra",
    body:
      "Quando exércitos inimigos se encontram abre-se uma bolha de batalha de 1–6 dias; reforços entram. O cartão de batalha mostra três atos e duas decisões: **Comprometer reservas** ou **Recuar**. Moral, qualidade (Ideias, equipamento) e número decidem. Batalhas viram marcos com nome no mapa.",
    aliases: ["batalha"],
  },
  {
    id: "cerco",
    title: "Cercos",
    category: "guerra",
    body:
      "Para tomar uma cidade, cerque-a: as muralhas têm resistência e a guarnição tem comida. A cidade cai por fome, assalto ou surtida fracassada. O prodígio Tremor derruba muralhas.",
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
      "Cada cidade constrói unidades na sua janela. Custam bens, [[riqueza|Riqueza]], [[mao-de-obra|mão de obra]] e tempo, e se mantêm com soldo e bens por mês. Tipos iniciais: [[lanceiros|Lanceiros]], [[arqueiros|Arqueiros]] e [[cavaleiros|Cavaleiros]]; outros são liberados por [[pesquisa|Ideias]]. E as civis: [[colono|Colono]] e [[explorador|Explorador]].\n\nCada unidade tem **homens sãos, feridos e mortos**: feridos voltam com o tempo (barra verde), mortos não.",
    aliases: ["unidade", "tropas", "recrutar", "construir unidade"],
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
    body: "Atiram antes do choque e sofrem no corpo a corpo. Melhoram com o Arco Composto.",
  },
  {
    id: "cavaleiros",
    title: "Cavaleiros",
    category: "unidades",
    body: "Rápidos e fortes no ataque; exigem [[bem-cavalos|cavalos]]. A Cavalaria Pesada vem com Ideias.",
    aliases: ["cavalaria"],
  },
  {
    id: "colono",
    title: "Colono",
    category: "unidades",
    summary: "Tira gente da cidade, come muita comida até fundar uma aldeia com Colonizar.",
    body:
      "Construído numa cidade, leva parte da população dela e come muita comida por mês até assentar (o custo aparece antes de construir). Anda sozinho ou dentro de um exército. A ação **Colonizar** funda uma aldeia onde ele está. O ícone acima dele diz se o lugar terá **terra** ou **mar** (acesso à costa). A IA usa o mesmo sistema.",
    aliases: ["colonizar", "colonos", "colonização"],
  },
  {
    id: "explorador",
    title: "Explorador",
    category: "unidades",
    body:
      "Rápido e de olhar longo: revela o [[nevoa|mar de nuvens]] cerca de 3× mais longe que as outras unidades. Também sofre [[desgaste]], e isso é o limite natural de até onde chega a pé.",
    aliases: ["exploradores", "exploração"],
  },
  {
    id: "suprimento",
    title: "Suprimento",
    category: "unidades",
    summary: "Cada cidade sustenta algumas unidades; acima disso, ou longe de cidades, há desgaste.",
    body:
      "Cada cidade sustenta um número de unidades militares proporcional à população. Acima do limite, ou longe de cidades, há [[desgaste]]. Unidades reabastecem em cidades próprias, de [[alianca|aliados]] e de quem tem [[fronteiras-abertas|fronteiras abertas]] com você.",
    aliases: ["abastecimento", "limite de suprimento"],
  },
  {
    id: "desgaste",
    title: "Desgaste",
    category: "unidades",
    summary: "Barra sobre cada unidade: vermelho perde homens, amarelo estável, verde cura feridos.",
    body:
      "Toda unidade tem uma barra: **vermelho** perde homens devagar (feridos viram mortos), **amarelo** está estável, **verde** recupera os feridos. A cor final é a **pior** entre o [[suprimento]] e o setor de exército do [[orcamento|Orçamento]].\n\nUm ícone acima da unidade mostra o motivo: cidade sem capacidade (\"sustenta 2, há 4\"), longe de cidades, território fechado ou orçamento cortado. Passe o mouse nele.",
    aliases: ["atrito", "attrition", "feridos", "mortos"],
  },
  {
    id: "fronteiras",
    title: "Fronteiras",
    category: "unidades",
    summary: "Não se entra em território alheio sem fronteiras abertas, aliança ou guerra.",
    body:
      "Suas unidades só entram em terra própria, de [[alianca|aliados]], de quem tem [[fronteiras-abertas|fronteiras abertas]] com você, ou de quem está em [[guerra]] com você. Ao apontar um destino bloqueado, a ordem é recusada e o cursor explica o motivo.",
    aliases: ["fronteira fechada", "território"],
  },

  // ---------------- Diplomacia ----------------
  {
    id: "diplomacia",
    title: "Diplomacia",
    category: "diplomacia",
    summary: "Relações de −100 a +100, tratados, alianças e guerra, no cartão de cada reino.",
    body:
      "Cada par de reinos tem [[relacoes|relações]] de −100 a +100. Pelo [[cartao-diplomatico|cartão diplomático]] você melhora relações, propõe [[tratados]], forma [[alianca|alianças]] e declara [[guerra]]. A IA tem interesses próprios (vizinhança, rivalidade, fé, cultura, poder) e muda as relações sozinha.",
  },
  {
    id: "relacoes",
    title: "Relações",
    category: "diplomacia",
    summary: "De −100 a +100 entre cada par de reinos; decidem se um tratado é aceito.",
    body:
      "Sobem com presentes, tratados, casamentos e a ação **Melhorar relações**; caem com guerras, disputas de fronteira, recusas e rivalidade, e derivam devagar todo mês. Um reino só aceita um tratado se relação + interesse vencer a [[relutancia|relutância]].",
    aliases: ["relação", "melhorar relações"],
  },
  {
    id: "relutancia",
    title: "Relutância",
    category: "diplomacia",
    body:
      "A trava dos [[tratados]]: cada tipo exige uma soma mínima de [[relacoes|relação]] e interesse. Aliança é o mais difícil; compartilhar mapas, o mais fácil.",
  },
  {
    id: "tratados",
    title: "Tratados",
    category: "diplomacia",
    body:
      "Acordos entre dois reinos: [[compartilhar-mapas|compartilhar mapas]], [[fronteiras-abertas|fronteiras abertas]], [[alianca|aliança]], portos compartilhados (com a marinha) e [[tratados-comerciais|comércio]]. Assinar um tratado revela o território do outro reino. Romper um tratado custa relação.",
    aliases: ["tratado", "romper tratado"],
  },
  {
    id: "compartilhar-mapas",
    title: "Compartilhar mapas",
    category: "diplomacia",
    body: "Os dois reinos passam a ver o que o outro já descobriu do [[nevoa|mar de nuvens]].",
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
      "O tratado mais forte. Quando um aliado entra em guerra, **defensiva ou ofensiva**, ele chama os aliados; cada um precisa **aceitar** o chamado, e recusar custa cerca de −30 de [[relacoes|relação]]. Você também é chamado e decide. Aliados abrem fronteiras e [[suprimento]] um ao outro. Cidades aliadas têm placa azul no mapa; inimigas, vermelha.",
    aliases: ["aliado", "aliados", "chamar aliados"],
  },
  {
    id: "cartao-diplomatico",
    title: "Cartão diplomático",
    category: "diplomacia",
    body:
      "Clique num reino para abrir: bandeira, [[relacoes|relação]], [[tratados]] em vigor, [[alianca|aliança]], [[guerra]] e a ação Melhorar relações.",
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
  madeira: "Obras, móveis, carvão e barcos.",
  pedra: "Obras e muralhas.",
  argila: "Vira cerâmica na Olaria.",
  la: "Vira tecidos.",
  linho: "Vira tecidos e papel.",
  cobre: "Com estanho, vira bronze.",
  estanho: "Raríssimo (poucas jazidas no mundo). Sem ele não há bronze: cortar as Rotas do Estanho enfraquece exércitos.",
  ferro: "Armas e ferramentas da era do Ferro; o exército consome.",
  ouro: "Joias e riqueza dos letrados.",
  cavalos: "Exigidos pelos Cavaleiros; nascem na estepe.",
  piche: "Combustível das fundições e calafeto dos barcos.",
  bronze: "Armas e ferramentas antes do ferro.",
  ferramentas: "Aceleram obras e aumentam a eficiência (até ~+50%).",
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
  BY_ALIAS.set(normalize(e.title), e);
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
