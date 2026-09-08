/**
 * O roteador: texto livre -> palavra-chave de catálogo.
 *
 * É o único lugar do projeto que custa dinheiro, e ele é barato justamente
 * porque o trabalho pedido ao modelo é minúsculo. A tentação seria mandar a
 * IA DESENHAR a forma; o que ela faz aqui é só ENDEREÇAR — traduzir
 * "aquele bicho de tromba" em `elephant` e deixar que um humano que modelou
 * um elefante de verdade resolva o resto.
 *
 * Ordem de grandeza (Haiku 4.5, US$ 1/MTok de entrada e US$ 5/MTok de saída):
 * ~US$ 0,0004 por termo novo, contra ~US$ 0,55 de um text-to-3D. E termo
 * repetido custa ZERO — a resposta fica no cache do CDN por uma semana.
 *
 * Quem chama já esgotou os seis acervos com o termo cru: o resolver só pede
 * tradução para o que ninguém soube responder (`ShapeProvider.#doGather`).
 * Então o gasto cai exatamente sobre os termos que motivaram existir isto.
 */

import Anthropic from '@anthropic-ai/sdk';

/**
 * Haiku 4.5 é o menor modelo da geração atual, e é folgado para a tarefa:
 * o que se pede aqui é vocabulário e bom senso, não raciocínio.
 */
const MODEL = 'claude-haiku-4-5';

/**
 * A saída são poucas palavras mais a frase de leitura. O teto existe só para
 * conter acidente — o custo real é a entrada, que é o prompt fixo.
 */
const MAX_TOKENS = 320;

/** Teto de espera. Mais que isso e é melhor um "não achei" honesto. */
const TIMEOUT_MS = 8000;

const SYSTEM = `Você endereça modelos 3D em catálogos de língua inglesa (Poly Pizza, Objaverse, Poly Haven, Sketchfab, Smithsonian, Thingiverse).

Recebe o que uma pessoa digitou — em português ou em inglês, com gíria ou rodeio — e devolve os substantivos EM INGLÊS que têm mais chance de achar o objeto no catálogo.

OS DOIS IDIOMAS SÃO DE PRIMEIRA CLASSE. Português brasileiro e inglês chegam com a mesma frequência e merecem o mesmo cuidado. Em português, traduza a COISA, não a palavra: "coisa de sentar" é "chair", não "sitting thing"; "bicho de tromba" é "elephant"; "glóbulo vermelho" é "red blood cell". Em inglês, o pedido já está no idioma certo — seu trabalho ali é de precisão, não de tradução.

Regras:
- Substantivo concreto e comum, no singular, minúsculo. "elephant", não "an elephant" nem "Elephants".
- ORDEM: do MAIS FIEL ao pedido para o mais genérico, nunca o contrário. Quem escreveu "border collie" quer um border collie; devolva ["border collie", "dog"]. Começar pelo genérico joga fora a única informação que a pessoa se deu ao trabalho de digitar.
- QUALIFICADOR MANDA. Toda palavra que a pessoa acrescentou está lá para estreitar a busca, e o primeiro termo tem que preservar esse estreitamento. "esp32 board" não é "esp32": é ["esp32 development board", "esp32 devkit", "microcontroller board"]. "red blood cell" não é "cell". Só depois vale afrouxar.
- NOME TÉCNICO É NOME PRÓPRIO DE UM OBJETO. Componente eletrônico, peça, ferramenta, modelo de carro, arma, instrumento: mantenha o nome como está e acrescente o que ele É. "esp32" -> ["esp32", "esp32 development board", "microcontroller board"]. "raspberry pi" -> ["raspberry pi", "single board computer"]. "sr-71" -> ["sr-71 blackbird", "airplane"]. Traduzir isso para o genérico é perder o pedido.
- Descrição indireta vira o objeto: "aquele bicho de tromba" -> ["elephant"]. "o negócio de tocar música com cordas" -> ["guitar"].
- Nome próprio vira a coisa física quando existe uma: "Cristo Redentor" -> ["christ the redeemer", "statue"]. "iPhone" -> ["iphone", "smartphone"].
- No máximo 3 termos. Menos é melhor.
- NUNCA devolva um acessório do objeto no lugar do objeto. Se a pessoa pediu "esp32", ela quer a placa — nem "esp32 case", nem "esp32 enclosure", nem "esp32 holder". Case, capa, suporte e base são outro objeto.
- Se não tem forma física possível — sentimento, ideia abstrata, adjetivo solto, verbo, xingamento, texto sem sentido — devolva lista vazia e abstrato=true. Não invente uma metáfora visual.

Devolva também "leitura": uma frase curta EM PORTUGUÊS dizendo que objeto a pessoa quer, do jeito que você entendeu. Ela não vai para busca nenhuma — serve para um segundo modelo julgar os resultados contra a intenção, e não contra a palavra. Seja concreto e diga o que o objeto É: para "esp32", "a placa microcontroladora ESP32 em si, não a caixa dela"; para "cachorro", "o animal cachorro". Vazia quando abstrato=true.`;

const SCHEMA = {
  type: 'object',
  properties: {
    keywords: {
      type: 'array',
      items: { type: 'string' },
      description: 'Substantivos em inglês, do mais provável ao menos. Vazio se abstrato.',
    },
    abstract: {
      type: 'boolean',
      description: 'true quando o termo não tem forma física em catálogo nenhum.',
    },
    leitura: {
      type: 'string',
      description: 'Frase curta, em português, do objeto que a pessoa quer. Vazia se abstrato.',
    },
  },
  required: ['keywords', 'abstract', 'leitura'],
  additionalProperties: false,
};

/**
 * Cache em memória do processo — a mesma rede de segurança dos outros
 * endpoints. O cache que importa é o do CDN, abaixo; este só evita gastar
 * duas vezes num aperto de F5 enquanto a instância está quente.
 */
const memo = new Map();
const MEMO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Teto de entradas, igual ao de `api/select.js`.
 *
 * O TTL sozinho não segura nada: ele é conferido na LEITURA, então uma
 * entrada que ninguém mais consulta nunca vence — ela só ocupa memória. Numa
 * instância serverless que fica quente, o Map crescia sem limite.
 */
const MEMO_MAX = 300;

let client = null;

export default async function handler(req, res) {
  if (!process.env.ANTHROPIC_API_KEY) {
    // 501 e não 500: isto não é falha, é recurso desligado. O cliente
    // desliga o roteador em silêncio e o app segue funcionando sem ele.
    return json(res, 501, { error: 'router_disabled' });
  }

  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!query) return json(res, 400, { error: 'missing_query' });

  const cached = memo.get(query);
  if (cached && Date.now() - cached.at < MEMO_TTL_MS) {
    return json(res, 200, cached.body);
  }

  client ??= new Anthropic();

  try {
    const response = await client.messages.create(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: SYSTEM,
        // Zero para que o mesmo termo produza a mesma chave: um roteador que
        // varia sozinho tornaria o cache mentiroso e os acertos irrepetíveis.
        temperature: 0,
        messages: [{ role: 'user', content: query }],
        output_config: { format: { type: 'json_schema', schema: SCHEMA } },
      },
      { timeout: TIMEOUT_MS },
    );

    const parsed = readJson(response);
    if (!parsed) return json(res, 502, { error: 'unparseable' });

    const body = {
      query,
      keywords: (parsed.keywords ?? []).slice(0, 3).map(String),
      abstract: Boolean(parsed.abstract),
      // A leitura viaja junto porque já foi paga: são ~15 tokens de saída na
      // MESMA chamada, e é o que deixa a peneira julgar "cachorro" contra o
      // animal em vez de contra a palavra.
      leitura: String(parsed.leitura ?? '').slice(0, 160),
    };

    lembrar(query, body);
    return json(res, 200, body);
  } catch (error) {
    // Erro de cota, de rede ou de chave: o roteador simplesmente não opinou.
    // Nada aqui pode impedir o app de responder "não achei".
    console.error('[dustform] roteador falhou:', error);
    return json(res, 502, { error: 'router_failed', message: String(error?.message ?? error) });
  }
}

/**
 * Lê o JSON da resposta.
 *
 * `output_config.format` obriga a saída a respeitar o schema, então o
 * `JSON.parse` aqui não é validação — é só desembrulhar. O `parsed_output`
 * vem pronto quando se usa o helper `messages.parse()`; com `create()` o
 * conteúdo chega como bloco de texto, e aceitar os dois deixa o handler
 * indiferente a qual caminho o SDK tomar.
 */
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

/** Guarda respeitando o teto: o Map itera na ordem de inserção, o 1º é o mais velho. */
function lembrar(query, body) {
  memo.set(query, { at: Date.now(), body });
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value);
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // Uma tradução não muda, e é o único resultado do projeto que custa
  // dinheiro para produzir — vale guardar no CDN por bastante tempo. O
  // max-age=0 mantém o navegador revalidando, como nos outros endpoints.
  res.setHeader(
    'Cache-Control',
    status === 200
      ? 'public, max-age=0, s-maxage=2592000, stale-while-revalidate=2592000'
      : 'no-store',
  );
  res.end(JSON.stringify(body));
}
