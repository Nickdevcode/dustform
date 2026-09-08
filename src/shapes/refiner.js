/**
 * O lado do cliente do selecionador.
 *
 * Manda os candidatos que a busca achou para `/api/select` e recebe de volta
 * só os que realmente são o objeto pedido. É o degrau que separa "casou uma
 * palavra" de "é isso mesmo".
 *
 * Duas regras de segurança governam este módulo, e as duas dizem a mesma
 * coisa: **ele nunca pode piorar a busca.** Se o endpoint estiver desligado,
 * se a rede cair, se a resposta vier estranha — devolve a lista como veio.
 * Sem IA, o app é o de antes; nunca um app quebrado.
 */

/**
 * A versão faz parte da chave, e ela acompanha o PROMPT — não o código.
 *
 * O que fica guardado aqui é o julgamento de um modelo sob um prompt
 * específico. Mudar o prompt muda o julgamento, mas não invalida nada do que
 * já está no navegador de quem usou a versão anterior: o termo continua
 * respondendo a decisão velha, para sempre, e o conserto fica invisível.
 *
 * Aconteceu em 08/09/2026, comigo mesmo, duas vezes seguidas — eu apertei o
 * prompt, medi de novo e vi o resultado ERRADO, achando que o conserto não
 * tinha pegado. É a mesma família do bug do `Cache-Control` que já mordeu
 * este projeto: cache servindo o passado se parece com código quebrado.
 *
 * **Ao editar o SYSTEM de `api/select.js`, suba este número.**
 */
const STORAGE_KEY = 'dustform:selecoes:v3';
const MAX_ENTRIES = 200;

/**
 * Quantos candidatos vão para julgamento.
 *
 * O teto é de RELÓGIO, não de dinheiro. Medido em 08/09/2026: "chair" trazia
 * 50 candidatos, a peneira aprovava 39, e a chamada levava 2,3 s — porque o
 * que um LLM leva para responder é governado pelo que ele ESCREVE, e escrever
 * 39 índices é escrever 39 vezes. Com 28 entrando e no máximo 12 saindo, a
 * chamada cai para perto de um segundo, e doze modelos diferentes já são mais
 * variedade do que qualquer pessoa percebe numa sessão.
 */
const MAX_CANDIDATOS = 28;

/**
 * Roda em TODO pedido com mais de um candidato — inclusive nos de uma palavra.
 *
 * A primeira versão só rodava a partir de duas palavras, com o argumento de
 * que "dog" o casamento local resolve sozinho. A medição de 08/09/2026
 * desmentiu isso na primeira tentativa: `cachorro`, uma palavra, trouxe
 * "Coleira de Cachorro" — a coleira, não o cachorro. Um acervo que casa texto
 * erra igual com uma palavra e com três; o que muda é só o disfarce.
 *
 * A economia que a trava trazia era de US$ 0,0003 por termo NOVO, e o cache
 * cobre toda repetição. Era pagar em qualidade por um desconto que não
 * aparece na conta.
 */

/**
 * Monta o filtro a ser injetado no `ShapeResolver`.
 *
 * @returns {(query: string, candidates: object[], hint?: string) => Promise<object[]>}
 */
export function createRefiner() {
  const memory = load();
  let disponivel = true;

  return async function refine(query, candidates, hint = '') {
    // Inclusive com UM candidato: aí a pergunta deixa de ser "qual" e passa a
    // ser "é este mesmo?", que é quando o erro chega à tela sem concorrência.
    if (candidates.length === 0) return candidates;

    // O corte precisa ser JUSTO entre os acervos, e é por isso que ele mora
    // aqui e não no servidor: os índices que o modelo devolve apontam para a
    // lista que foi enviada, então quem reordena tem que ser quem aplica.
    const enviados = intercalarPorFonte(candidates).slice(0, MAX_CANDIDATOS);

    // A leitura entra na chave: julgar "cachorro" com e sem a leitura "o
    // animal cachorro" são duas perguntas diferentes, e guardar as duas sob a
    // mesma chave serviria a resposta de uma para a outra.
    const chave = `${query}|${hint}|${enviados.map((c) => c.key).join(',')}`;
    const guardado = memory.get(chave);
    if (guardado) return aplicar(enviados, guardado);

    // O interruptor fica DEPOIS do cache, de propósito. Ele vira `false` para
    // sempre no primeiro 501, e o que está no `localStorage` é julgamento já
    // pago e ainda correto — desligá-lo junto reintroduziria na tela exatamente
    // os candidatos que a IA tinha rejeitado para aquele termo.
    if (!disponivel) return candidates;

    let response;
    try {
      response = await fetch('/api/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          // A leitura que o roteador já fez, quando houve uma. Não custa
          // chamada nova — veio junto da tradução.
          hint,
          candidates: enviados.map((c) => ({
            label: c.label,
            source: c.source,
            // A categoria vale mais que o rótulo quando o autor nomeou o
            // modelo de "My model" — e no Objaverse isso é comum.
            context: c.context,
          })),
        }),
      });
    } catch (error) {
      console.warn('[dustform] selecionador inacessível:', error);
      return candidates;
    }

    if (response.status === 501) {
      console.info('[dustform] selecionador desligado (sem ANTHROPIC_API_KEY)');
      disponivel = false;
      return candidates;
    }

    if (!response.ok) {
      console.warn(`[dustform] selecionador respondeu ${response.status}`);
      return candidates;
    }

    const { keep = [] } = await response.json();

    // Lista vazia é resposta legítima: significa "nenhum destes é a coisa".
    // Mas ela também é o que uma resposta quebrada produziria, e por isso
    // NÃO é guardada — só o resultado que efetivamente peneirou algo vira
    // cache. Uma peneira vazia errada, guardada, condenaria o termo.
    if (keep.length === 0) return [];

    remember(memory, chave, keep);
    return aplicar(enviados, keep);
  };
}

/**
 * Intercala os candidatos por acervo, um de cada vez, em rodízio.
 *
 * A lista chega concatenada — todos os do primeiro provider, depois todos do
 * segundo — porque é assim que a busca paralela a monta. Cortar essa lista
 * pelo tamanho não corta os piores: corta os ÚLTIMOS ACERVOS inteiros. Com 50
 * candidatos e teto de 28, o Thingiverse e o Smithsonian simplesmente não
 * eram julgados, e o sorteio de variedade perdia dois dos seis acervos sem
 * que nada no código dissesse isso.
 *
 * Em rodízio, o corte tira o excedente de todo mundo por igual. Dentro de
 * cada acervo a ordem é preservada, que é a ordem de relevância que ele
 * mesmo devolveu.
 */
function intercalarPorFonte(candidates) {
  const filas = new Map();
  for (const candidate of candidates) {
    if (!filas.has(candidate.source)) filas.set(candidate.source, []);
    filas.get(candidate.source).push(candidate);
  }

  const saida = [];
  const listas = [...filas.values()];
  for (let volta = 0; saida.length < candidates.length; volta++) {
    for (const lista of listas) {
      if (volta < lista.length) saida.push(lista[volta]);
    }
  }
  return saida;
}

/**
 * Aplica os índices aprovados, preservando a ordem que o modelo devolveu.
 *
 * A ordem NÃO é decorativa: o `#pick` do resolver sorteia com peso decrescente
 * sobre ela, então o que a peneira colocou em primeiro tem mais chance de ir
 * para a tela. Era informação que estava sendo produzida e jogada fora — o
 * sorteio antigo reembaralhava tudo por igual.
 */
function aplicar(candidates, keep) {
  const escolhidos = keep.map((i) => candidates[i]).filter(Boolean);
  return escolhidos.length > 0 ? escolhidos : candidates;
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return new Map(raw ? JSON.parse(raw) : []);
  } catch {
    return new Map();
  }
}

function remember(memory, chave, keep) {
  memory.set(chave, keep);

  // O Map itera na ordem de inserção: a primeira chave é a mais antiga.
  while (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value);

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...memory]));
  } catch {
    /* sem espaço ou sem permissão — segue o jogo */
  }
}
