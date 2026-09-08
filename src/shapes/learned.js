/**
 * O que esta máquina já aprendeu sobre quais termos dispensam a IA.
 *
 * O vocabulário gerado (`catalog-words.js`) cobre 1.146 palavras, e é bom —
 * mas é o vocabulário de UM acervo entre seis. "castle", "dragon" e "sword"
 * não estão lá e acertam sozinhos na Poly Pizza; sem memória, cada um deles
 * pagaria uma tradução inútil toda primeira vez, em toda máquina.
 *
 * Então a primeira vez paga e ensina. Da segunda em diante o termo entra na
 * mesma faixa de "dog" e "chair": busca crua, custo zero, sem esperar por
 * IA nenhuma.
 *
 * O erro barato aqui é lembrar de menos (paga uma tradução a mais), e o caro
 * é lembrar de mais — um termo marcado como resolvido por engano nunca mais
 * chama o roteador. Por isso só entra aqui o que a busca crua resolveu SEM
 * ajuda e SEM ser esvaziado pela peneira.
 */

const STORAGE_KEY = 'dustform:autonomos:v1';
const MAX_ENTRIES = 600;

export function createLearnedTerms() {
  const termos = load();

  return {
    /** @param {string} key */
    knows(key) {
      return termos.has(key);
    },

    /** @param {string} key */
    remember(key) {
      if (!key || termos.has(key)) return;
      termos.add(key);

      // Set itera na ordem de inserção: o primeiro é o mais antigo.
      while (termos.size > MAX_ENTRIES) {
        termos.delete(termos.values().next().value);
      }

      persist(termos);
    },

    /** @param {string} key Termo que precisou de ajuda — desaprende. */
    forget(key) {
      if (termos.delete(key)) persist(termos);
    },

    get size() {
      return termos.size;
    },
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    // Aba anônima, cota estourada: aprender é otimização, nunca requisito.
    return new Set();
  }
}

function persist(termos) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...termos]));
  } catch {
    /* segue o jogo */
  }
}
