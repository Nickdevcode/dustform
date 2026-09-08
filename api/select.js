/**
 * O selecionador: entre o que a busca achou, o que é DE VERDADE o que se pediu.
 *
 * O roteador (`api/route.js`) resolve o endereçamento — "glóbulo vermelho"
 * vira `red blood cell`. Este resolve o que vem depois: os acervos casam
 * texto, e casar texto não é entender. Medido em 08/09/2026:
 *
 *   "red blood cell"  -> Healthy Red Blood Cell, White blood cell
 *
 * As duas passam em qualquer piso textual. Só uma é vermelha.
 *
 * O modelo aqui não escolhe UM — ele PENEIRA. Devolve o subconjunto que
 * realmente atende o pedido, e o sorteio de variedade continua rodando por
 * cima disso. Escolher um mataria o "sempre variado", que é decisão de
 * produto anterior a este arquivo.
 *
 * É POST porque o corpo carrega a lista de candidatos, que não cabe numa
 * query string. Em troca perde o cache de CDN — quem cobre a repetição aqui
 * é o memo do processo e o `localStorage` do cliente.
 */

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-haiku-4-5';
const MAX_TOKENS = 300;
const TIMEOUT_MS = 8000;

/**
 * Teto de candidatos enviados.
 *
 * Seis acervos devolvendo até 12 cada dá 70+; a 6 tokens por título, isso
 * dobraria o custo da chamada para julgar modelos que o sorteio dificilmente
 * escolheria. Os primeiros já vêm ordenados por relevância de cada acervo.
 */
const MAX_CANDIDATES = 40;

const SYSTEM = `Você separa, numa lista de modelos 3D achados por busca textual, quais REALMENTE são o objeto que a pessoa pediu.

A busca casa palavras, e casar palavra não é entender. Seu trabalho é jogar fora o que casou por acidente.

A PERGUNTA ÚNICA, item por item: se a pessoa visse SÓ este modelo, ela diria "é isso que eu pedi"? Se a resposta for "não, mas tem a ver", corte.

O que descartar, e estes são os erros mais comuns:

- ACESSÓRIO DE UM OBJETO NÃO É O OBJETO. Esta é a regra que mais salva, e a mais fácil de errar, porque o acessório quase sempre repete o nome inteiro do objeto no título. Case, capa, caixa, suporte, base, berço, encaixe, tampa, moldura, coleira, estojo, housing, enclosure, holder, mount, stand, bracket, tray, dock, cover, sleeve, box: são o NEGATIVO do objeto, o vazio com a forma dele. "ESP32 DevKit Case" e "Esp32 wroom case" não são um ESP32 — são as caixinhas onde um ESP32 mora. Coleira de cachorro não é cachorro. Suporte de celular não é celular. CORTE TODOS, inclusive quando o pedido é só o nome do objeto sem qualificador: quem escreve "esp32" quer a placa, não o abrigo dela, e quem escreve "cachorro" quer o bicho.
- OBJETO RELACIONADO não é o objeto. Cachorro-quente não é cachorro. Casinha de cachorro não é cachorro. Chaveiro com pata não é cachorro. Todos "têm a ver" — nenhum é.
- SUBTIPO ERRADO não serve quando o pedido é específico. "cowboy hat" pede chapéu de cowboy: sombrero não é, chapéu de pirata não é, chapéu de safári não é. Se o pedido fosse só "hat", os quatro serviriam.
- Parte quando se pediu o todo, e o todo quando se pediu a parte. Uma peça solta de dentro do objeto ("camera shield", "upper case", "lower case") não é o objeto montado.
- Cena, coleção ou pacote quando se pediu um objeto ("TinyLivingPack" para "table").
- Objeto vizinho que casou uma palavra: "White blood cell" para "red blood cell" é outra célula. "ESP 8266" para "esp32" é outro chip.

O que MANTER:
- Variações legítimas da MESMA coisa: cores, estilos, poses, níveis de detalhe, marcas diferentes do mesmo tipo de peça. Cinco cadeiras diferentes para "chair" são cinco acertos, não quatro erros. Para "esp32", tanto "ESP32 WROOM" quanto "Adafruit HUZZAH32 ESP32 Feather" são placas ESP32 de verdade.
- O objeto certo com nome feio, MAS SÓ QUANDO HÁ CATEGORIA. Este ponto é a regra mais delicada aqui:
  - O rótulo é o nome que o autor deu ao modelo, e muitos são ruins: "My model", "untitled", "Scooby_Intro", "Wed, 17 Oct 2018 19:26:44", código interno, nome em outro idioma.
  - Quando o item traz "categoria", ela vem de um índice curado e é MAIS CONFIÁVEL que o rótulo. Rótulo sem sentido + categoria "dog" é um cachorro: mantenha.
  - Rótulo sem sentido e SEM categoria não é evidência de nada — é ausência de evidência. CORTE. Não existe benefício da dúvida sem alguma evidência para duvidar a favor.
  - O benefício da dúvida também não vale para um objeto que você conseguiu identificar e que é outra coisa.

IDIOMA. O pedido chega em português ou em inglês com a mesma frequência, e os dois são cidadãos de primeira classe. Os TÍTULOS, esses, vêm em qualquer idioma — muito acervo é brasileiro. Julgue pelo objeto, nunca pela língua: "Cachorro Caramelo Lowpoly" é um acerto perfeito para "dog", e "Coleira de Cachorro" é um erro para "cachorro". O pedido também pode ser um rodeio em vez do nome ("aquele bicho de tromba" = elefante, "coisa de sentar" = cadeira): descubra o que foi pedido e julgue contra ISSO. Um modelo que apenas repete uma palavra do rodeio ("bicho", "coisa") não é o objeto.

Se vier uma linha "Leitura do pedido", ela é a interpretação já feita do que a pessoa quis dizer — use-a como o alvo, especialmente quando o pedido original não é inglês.

Na dúvida entre manter um duvidoso e cortar, CORTE: quase sempre há outro candidato certo na lista, e quando não há, um "não achei" honesto vale mais que um objeto errado com cara de acerto.

Devolva os índices dos que ficam, DO MELHOR PARA O PIOR — a ordem é usada de verdade: o primeiro tem mais chance de ir para a tela. NO MÁXIMO 12 índices: passar disso não acrescenta variedade nenhuma e só faz a pessoa esperar mais pela resposta. Se houver mais de 12 acertos, devolva os 12 melhores. Lista vazia é resposta legítima.`;

const SCHEMA = {
  type: 'object',
  properties: {
    keep: {
      type: 'array',
      items: { type: 'integer' },
      description: 'Índices dos candidatos que realmente são o objeto pedido, do melhor ao pior. No máximo 12.',
    },
  },
  required: ['keep'],
  additionalProperties: false,
};

/**
 * Memo do processo. O cache que cobre sessões é o do cliente.
 *
 * Ele guarda o julgamento feito sob o SYSTEM atual, então em desenvolvimento
 * ele SOBREVIVE a uma edição do prompt: o middleware do Vite reexecuta o
 * módulo, mas a resposta velha continua sendo servida para a mesma lista de
 * candidatos. Se você mudou o prompt e a medição não mudou, reinicie o
 * servidor antes de concluir qualquer coisa. (Do lado do cliente a trava é a
 * versão em `STORAGE_KEY`, ver `src/shapes/refiner.js`.)
 */
const memo = new Map();
const MEMO_TTL_MS = 24 * 60 * 60 * 1000;
const MEMO_MAX = 200;

let client = null;

export default async function handler(req, res) {
  if (!process.env.ANTHROPIC_API_KEY) {
    // 501 e não 500: recurso desligado, não falha. O cliente devolve a lista
    // intacta e o app continua com o comportamento que tinha antes.
    return json(res, 501, { error: 'selector_disabled' });
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch {
    return json(res, 400, { error: 'bad_body' });
  }

  const query = String(body?.query ?? '').trim().slice(0, 120);
  const candidates = Array.isArray(body?.candidates)
    ? body.candidates.slice(0, MAX_CANDIDATES)
    : [];

  // A leitura que o roteador já fez do pedido, quando existe. Não é uma
  // chamada nova: ela veio de graça junto da tradução, e é o que permite
  // julgar um pedido em português contra o objeto, não contra a palavra.
  const hint = String(body?.hint ?? '').trim().slice(0, 160);

  if (!query || candidates.length === 0) return json(res, 400, { error: 'missing_input' });

  const chave = `${query}|${hint}|${candidates.map((c) => c.label).join('|')}`;
  const cached = memo.get(chave);
  if (cached && Date.now() - cached.at < MEMO_TTL_MS) return json(res, 200, cached.body);

  client ??= new Anthropic();

  try {
    const response = await client.messages.create(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: SYSTEM,
        temperature: 0,
        messages: [{ role: 'user', content: montarPedido(query, candidates, hint) }],
        output_config: { format: { type: 'json_schema', schema: SCHEMA } },
      },
      { timeout: TIMEOUT_MS },
    );

    const parsed = readJson(response);
    if (!parsed) return json(res, 502, { error: 'unparseable' });

    // Índices fora da faixa ou repetidos viriam de alucinação; filtrar aqui é
    // barato e impede que o cliente tente ler um candidato que não existe.
    const vistos = new Set();
    const keep = (parsed.keep ?? [])
      .map(Number)
      .filter((i) => Number.isInteger(i) && i >= 0 && i < candidates.length)
      .filter((i) => !vistos.has(i) && vistos.add(i));

    const body_ = { query, keep };
    lembrar(chave, body_);
    return json(res, 200, body_);
  } catch (error) {
    console.error('[dustform] selecionador falhou:', error);
    return json(res, 502, { error: 'selector_failed' });
  }
}

/**
 * Monta a lista numerada.
 *
 * Uma linha por candidato, o índice na frente. O acervo entra porque diz algo
 * sobre a confiabilidade do nome (a Poly Haven nomeia bem, o Objaverse nem
 * sempre), e a categoria entra quando existe porque é o único sinal honesto
 * de um modelo chamado "My model".
 *
 * A "Leitura do pedido" entra quando o roteador já interpretou o texto — em
 * português ela costuma ser mais informativa que o pedido cru.
 */
function montarPedido(query, candidates, hint) {
  const linhas = candidates.map((c, i) => {
    const partes = [`${i}. ${c.label ?? '(sem nome)'}`, `[${c.source}]`];
    if (c.context) partes.push(`categoria: ${c.context}`);
    return partes.join(' ');
  });

  const cabecalho = [`A pessoa pediu: "${query}"`];
  if (hint) cabecalho.push(`Leitura do pedido: ${hint}`);

  return `${cabecalho.join('\n')}\n\nCandidatos:\n${linhas.join('\n')}`;
}

/**
 * Lê o corpo da requisição nos dois ambientes.
 *
 * A Vercel já entrega `req.body` parseado; o middleware de dev do Vite não
 * faz nada disso e entrega o stream cru. Sem este ramo, o endpoint funciona
 * em produção e falha em desenvolvimento — o tipo de divergência que o
 * projeto evita montando o MESMO módulo nos dois lugares.
 */
async function readBody(req) {
  if (req.body) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Ver a nota gêmea em api/route.js: aceita o helper e o `create()` cru. */
function readJson(response) {
  if (response.parsed_output) return response.parsed_output;

  const text = response.content?.find((block) => block.type === 'text')?.text;
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function lembrar(chave, body) {
  memo.set(chave, { at: Date.now(), body });
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value);
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // POST não é cacheável por CDN. Quem guarda é o memo acima e o cliente.
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
