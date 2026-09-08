import { CATALOG_WORDS } from './catalog-words.js';

/**
 * A pergunta de UMA linha que decide se vale acordar a IA neste termo.
 *
 * O roteador é o único degrau que custa dinheiro, e o desenho antigo o
 * chamava tarde: só depois de a busca crua voltar vazia. Isso é ótimo para a
 * conta e péssimo para o relógio — quem escreve em português paga 1,3–1,7 s
 * de busca condenada ANTES de a tradução sequer começar, e só então mais uma
 * busca inteira. Três segundos para descobrir que "cachorro" é "dog".
 *
 * O conserto não é chamar sempre (aí "dog" e "chair", que acertam sozinhos,
 * passariam a custar). É saber ANTES, de graça, quando a busca crua vai
 * falhar — e disparar a tradução EM PARALELO com ela nesses casos.
 *
 * Três sinais, todos locais e instantâneos:
 *
 *   1. Marca de português no texto ORIGINAL (acento, ç, nh/lh, -ção). Prova
 *      positiva de que o pedido não é inglês, e os seis acervos são todos de
 *      língua inglesa.
 *   2. Toda palavra está no vocabulário dos acervos (`catalog-words.js`).
 *      Prova positiva de que a busca crua entende o termo. É o único sinal
 *      que dispensa a IA.
 *   3. O termo já se resolveu sozinho antes, nesta máquina. Aprendizado
 *      grátis: "castle" não está no vocabulário LVIS, mas acerta na Poly
 *      Pizza — depois do primeiro acerto ele nunca mais paga.
 *
 * Na dúvida, ROTEIA. Uma tradução desnecessária custa US$ 0,0005 uma única
 * vez (o CDN e o localStorage cobrem toda repetição); uma tradução que
 * faltou custa a forma errada na tela.
 */

/**
 * Marcas ortográficas que o inglês não tem.
 *
 * Não é detecção de idioma — é detecção de NÃO-INGLÊS, que é a pergunta que
 * importa aqui e é muito mais fácil. Roda sobre o texto CRU, antes de
 * `normalizeQuery` tirar os acentos.
 */
const MARCAS_NAO_INGLESAS = /[áàâãäéêëíïóôõöúüñçÁÀÂÃÄÉÊËÍÏÓÔÕÖÚÜÑÇ]|\b\w*(ção|ções|nh|lh|inho|inha)\w*\b/i;

/**
 * Palavras funcionais que denunciam uma frase em português ou espanhol.
 *
 * "aquele bicho de tromba" não tem um acento sequer, mas nenhuma dessas
 * palavras aparece num título de catálogo em inglês. Curta de propósito: cada
 * entrada aqui é uma afirmação forte, e um falso positivo só custa a chamada.
 */
const FUNCIONAIS = new Set([
  'aquele', 'aquela', 'aquilo', 'algo', 'alguma', 'algum', 'coisa', 'negocio',
  'treco', 'bicho', 'esse', 'essa', 'isso', 'este', 'esta', 'isto', 'uma',
  'com', 'sem', 'para', 'pra', 'dos', 'das', 'nos', 'nas', 'que', 'quem',
  'onde', 'como', 'meu', 'minha', 'seu', 'sua', 'nosso', 'muito', 'mais',
  'tipo', 'parece', 'igual', 'aqueles', 'aquelas', 'los', 'las', 'una',
]);

/**
 * @param {string} raw   o que a pessoa digitou, com acento e caixa
 * @param {string} key   o mesmo texto depois de `normalizeQuery`
 * @param {(term: string) => boolean} [resolveuSozinho]
 *   Consulta ao aprendizado local. Injetada para que este módulo continue
 *   puro — ele decide, não guarda memória.
 * @returns {boolean} true = dispare o roteador em paralelo com a busca
 */
export function needsRouting(raw, key, resolveuSozinho = () => false) {
  if (!key) return false;

  // Sinal 1: prova de que não é inglês. Decide sozinho, sem olhar o resto.
  if (MARCAS_NAO_INGLESAS.test(String(raw ?? ''))) return true;

  const palavras = key.split(' ').filter(Boolean);
  if (palavras.length === 0) return false;
  if (palavras.some((palavra) => FUNCIONAIS.has(palavra))) return true;

  // Sinal 3 antes do 2: o aprendizado local vale para o termo INTEIRO, e é
  // mais específico que julgar palavra por palavra.
  if (resolveuSozinho(key)) return false;

  // Sinal 2: o pedido inteiro cabe no vocabulário dos acervos.
  return !palavras.every((palavra) => conhecida(palavra));
}

/** Conhecida no singular também: "dogs" é tão pesquisável quanto "dog". */
function conhecida(palavra) {
  if (CATALOG_WORDS.has(palavra)) return true;
  if (palavra.endsWith('s') && CATALOG_WORDS.has(palavra.slice(0, -1))) return true;
  return false;
}
