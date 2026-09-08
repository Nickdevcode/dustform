import { looksAccessory, matches, words } from '../../api/_relevance.js';

/**
 * Ordena os candidatos crus por parecença, antes de qualquer IA.
 *
 * Importa o MESMO módulo que os handlers de `api/` usam. O caminho relativo
 * para fora de `src/` é feio e é de propósito: a alternativa era uma quarta
 * cópia de `singular()` e da lista de acessórios, e o cabeçalho daquele
 * arquivo existe justamente porque as três primeiras cópias divergiram.
 *
 * POR QUE ORDENAR AQUI, se a peneira julga logo depois:
 *
 * 1. O CORTE. A peneira recebe 28 candidatos, e "chair" traz 50. Quem fica de
 *    fora tem que ser o pior, não o último a chegar.
 * 2. O EMPATE. A peneira aprova até doze e devolve um ranking, mas ela julga
 *    "é isto ou não é" — entre dois acertos igualmente certos ela não tem
 *    critério, e a ordem que ela recebe vira a ordem que ela devolve.
 * 3. O DESLIGADO. Sem `ANTHROPIC_API_KEY` a peneira não roda, e esta ordem
 *    passa a ser a única que existe. É um ganho que não depende de IA.
 *
 * Não descarta nada. Cortar por contagem de palavra é decisão de acervo, que
 * já acontece dentro de cada handler com o contexto que só eles têm (tags,
 * categoria, popularidade). Aqui é só ordem.
 */

/** O quanto uma palavra casada vale, contra o desconto de parecer acessório. */
const PESO_PALAVRA = 10;
const DESCONTO_ACESSORIO = 15;

/**
 * @param {string} query
 * @param {Array<{label?: string, context?: string}>} candidates
 * @returns {Array} a mesma lista, reordenada; nunca filtrada
 */
export function preRank(query, candidates) {
  const queryWords = words(query);
  if (queryWords.length === 0 || candidates.length < 2) return candidates;

  return candidates
    .map((candidate, ordem) => {
      // A categoria entra junto do rótulo: no Objaverse ela é o único texto
      // confiável de um modelo chamado "My model".
      const texto = `${candidate.label ?? ''} ${candidate.context ?? ''}`;
      const candidateWords = words(texto);

      const casadas = matches(queryWords, candidateWords);
      const acessorio = looksAccessory(queryWords, candidateWords);

      return {
        candidate,
        ordem,
        nota: casadas * PESO_PALAVRA - (acessorio ? DESCONTO_ACESSORIO : 0),
      };
    })
    // `ordem` no desempate mantém a ordenação ESTÁVEL: dentro da mesma nota,
    // vale a relevância que cada acervo já tinha atribuído. Sem isso a ordem
    // dependeria do algoritmo de sort do motor, e a nuvem deixaria de ser
    // reproduzível entre navegadores.
    .sort((a, b) => b.nota - a.nota || a.ordem - b.ordem)
    .map((item) => item.candidate);
}
