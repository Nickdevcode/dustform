/**
 * O piso de relevância, compartilhado pelos acervos que casam por texto.
 *
 * O prefixo `_` mantém este arquivo fora das rotas: a Vercel só publica como
 * função os módulos de `api/` que não começam com underscore.
 *
 * Existia uma cópia de `singular()` em cada um dos três handlers, com um
 * comentário "ver a nota gêmea em api/shape.js" — o que é a confissão de que
 * deveriam ser um só. Vieram para cá junto com a regra que os três erravam.
 *
 * O DEFEITO QUE ISTO CONSERTA. A regra antiga era "casou QUALQUER palavra do
 * pedido, está dentro". Com pedido de uma palavra funciona; com pedido
 * composto, quem manda é a palavra mais genérica:
 *
 *   "arthur morgan hat"  -> Cowboy hat, Pirate hat, Safari Hat  (casou "hat")
 *   "red blood cell"     -> Fire Alarm, Food Apple 01           (casou "red")
 *
 * Nos dois casos a busca não falha — ela responde errado com cara de acerto,
 * que é exatamente o que o piso existe para impedir. E pior: como ela
 * "achou", o roteador nunca é consultado, e a pergunta boa nunca é feita.
 */

/**
 * Palavras significativas de um texto, já no singular.
 *
 * Corta as de até duas letras: "de", "do", "of", "the" casam com quase tudo e
 * só servem para inflar a contagem.
 */
export function words(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)
    .map(singular);
}

/**
 * Quantas palavras do pedido precisam casar para o modelo ser considerado.
 *
 * Uma palavra: uma, como sempre foi. Duas ou mais: pelo menos duas, e metade
 * quando o pedido é longo. É o número que separa "Cowboy hat" (casa 1 de 3
 * em "arthur morgan hat" — não é isso que foi pedido) de "Healthy Red Blood
 * Cell" (casa 3 de 3 em "red blood cell" — é exatamente isso).
 *
 * @param {number} total palavras significativas do pedido
 */
export function required(total) {
  if (total <= 1) return total;
  return Math.max(2, Math.ceil(total * 0.5));
}

/**
 * Quantas palavras do pedido aparecem no texto do modelo.
 *
 * @param {string[]} queryWords palavras do pedido, já normalizadas
 * @param {Iterable<string>} candidateWords palavras do título/tags, idem
 */
export function matches(queryWords, candidateWords) {
  const pool = candidateWords instanceof Set ? candidateWords : new Set(candidateWords);
  let hits = 0;
  for (const word of queryWords) if (pool.has(word)) hits++;
  return hits;
}

/**
 * Plural inglês simples -> singular.
 *
 * Não é um stemmer de verdade e não precisa ser: só existe para que "cats"
 * alcance o modelo "Cat", que é como as pessoas digitam. Erra em casos como
 * "bus" -> "bu", e por isso exige 4+ letras e trata o "es" antes do "s".
 */
export function singular(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ch|sh|ss|x|z)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Palavras que denunciam o ACESSÓRIO de um objeto em vez do objeto.
 *
 * Um case de ESP32, uma coleira de cachorro e um suporte de celular são o
 * negativo da coisa pedida — o vazio com a forma dela — e todos repetem o
 * nome inteiro do objeto no título, então casam perfeitamente qualquer piso
 * textual. No Thingiverse, que é um acervo de impressão 3D, eles não são o
 * ruído: são a MAIORIA. Medido em 08/09/2026, "esp32" trazia seis resultados
 * e os seis eram caixas.
 */
const ACESSORIOS = new Set([
  'case', 'cases', 'casing', 'housing', 'enclosure', 'holder', 'mount',
  'mounting', 'bracket', 'stand', 'dock', 'tray', 'cover', 'lid', 'sleeve',
  'box', 'clip', 'hanger', 'support', 'adapter', 'shield', 'frame',
  'capa', 'suporte', 'caixa', 'estojo', 'base', 'tampa', 'coleira',
]);

/**
 * O modelo parece o acessório de outra coisa, e não a coisa?
 *
 * Só acusa quando o PEDIDO não menciona o acessório: quem escreve "phone
 * case" quer a capa, e puni-la seria inverter o erro em vez de corrigi-lo.
 *
 * Não é motivo para descartar — é motivo para descer no ranking. Descartar
 * aqui exigiria uma certeza que uma lista de palavras não tem; quem tem
 * autoridade para cortar é a peneira, que lê o título inteiro.
 *
 * @param {string[]} queryWords
 * @param {string[]} candidateWords
 */
export function looksAccessory(queryWords, candidateWords) {
  if (queryWords.some((word) => ACESSORIOS.has(word))) return false;
  return candidateWords.some((word) => ACESSORIOS.has(word));
}
