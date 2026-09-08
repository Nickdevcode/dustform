/**
 * O lado do cliente do roteador.
 *
 * Traduz o que o usuário escreveu em chaves de catálogo, chamando `/api/route`
 * — que é onde mora a chave da Anthropic e, por consequência, o custo.
 *
 * Este módulo existe para que esse custo seja pago UMA vez por termo. Ele
 * guarda cada tradução no `localStorage`: a segunda vez que alguém digitar
 * "cachorro", em qualquer aba e em qualquer dia, sai de graça e sem rede. O
 * cache do CDN cobre o mesmo caso entre pessoas diferentes; este cobre a
 * mesma pessoa, que é o padrão de uso real (todo mundo repete os termos).
 *
 * QUANDO ELE É CHAMADO não se decide aqui — é `needsRouting.js` que decide, e
 * o `ShapeResolver` que aciona. Este módulo só sabe traduzir e lembrar.
 */

/**
 * A versão viaja na URL, e isso não é enfeite.
 *
 * A resposta do `/api/route` fica no CDN por 30 dias, e a chave do cache é a
 * URL inteira. Mudar o prompt sem mudar a URL significa servir por um mês a
 * tradução decidida pelo prompt velho — o mesmo defeito que já mordeu a
 * peneira duas vezes (ver `refiner.js`), só que com um cache muito mais
 * difícil de limpar, porque ele não está na máquina de ninguém.
 *
 * **Ao editar o SYSTEM de `api/route.js`, suba este número e o da chave abaixo.**
 */
const ROUTE_VERSION = '2';
const STORAGE_KEY = 'dustform:routes:v2';

/** Traduções guardadas. Um mapa pequeno de strings — cabe folgado. */
const MAX_ENTRIES = 400;

/**
 * @typedef {object} Rota
 * @property {string[]} keywords  chaves de catálogo, do mais fiel ao mais genérico
 * @property {string} leitura     o que a pessoa quis, em uma frase — para a peneira
 */

/**
 * Monta o tradutor a ser injetado no `ShapeResolver`.
 *
 * Devolve sempre uma função: se o endpoint estiver desligado (sem chave no
 * ambiente), ela responde vazio para sempre a partir da primeira tentativa, e
 * o app segue funcionando exatamente como funcionava antes de o roteador
 * existir. Falta de IA não é modo de erro aqui, é modo normal.
 *
 * @returns {(query: string) => Promise<Rota>}
 */
export function createRouter() {
  const memory = load();
  let disponivel = true;

  return async function translate(query) {
    // O CACHE VEM ANTES DO INTERRUPTOR, e a ordem inversa era um defeito.
    // `disponivel` vira false para sempre no primeiro 501, e o `localStorage`
    // sobrevive a sessões — então um navegador que já traduziu "cachorro"
    // ontem, com chave, perdia essa tradução hoje, sem chave, mesmo ela
    // estando ali em disco. Ler daqui não custa rede: não há o que desligar.
    const cached = memory.get(query);
    if (cached) return cached;

    if (!disponivel) return vazia();

    let response;
    try {
      response = await fetch(
        `/api/route?q=${encodeURIComponent(query)}&v=${ROUTE_VERSION}`,
      );
    } catch (error) {
      // Rede caiu no meio: não desliga nada, só não opina desta vez.
      console.warn('[dustform] roteador inacessível:', error);
      return vazia();
    }

    if (response.status === 501) {
      // Sem chave configurada. Não adianta perguntar de novo nesta sessão.
      console.info('[dustform] roteador desligado (sem ANTHROPIC_API_KEY)');
      disponivel = false;
      return vazia();
    }

    if (!response.ok) {
      console.warn(`[dustform] roteador respondeu ${response.status}`);
      return vazia();
    }

    const { keywords = [], abstract = false, leitura = '' } = await response.json();

    // Guarda inclusive o resultado VAZIO de um termo abstrato: "saudade" não
    // tem forma hoje nem vai ter amanhã, e perguntar de novo custaria de novo.
    const rota = { keywords: abstract ? [] : keywords, leitura };
    remember(memory, query, rota);
    return rota;
  };
}

function vazia() {
  return { keywords: [], leitura: '' };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return new Map(raw ? JSON.parse(raw) : []);
  } catch {
    // Aba anônima, cookies desligados, cota estourada: cachear é otimização,
    // nunca requisito.
    return new Map();
  }
}

function remember(memory, query, rota) {
  memory.set(query, rota);

  // O Map itera na ordem de inserção, então a primeira chave é a mais antiga.
  while (memory.size > MAX_ENTRIES) {
    memory.delete(memory.keys().next().value);
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...memory]));
  } catch {
    /* sem espaço ou sem permissão — segue o jogo */
  }
}
