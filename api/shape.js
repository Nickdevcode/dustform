/**
 * Proxy de busca no catálogo 3D da Poly Pizza.
 *
 * Existe por um motivo só: a chave da API não pode viver no navegador. A
 * própria documentação da Poly Pizza avisa que uma chave no cliente é
 * farejada e roubada em minutos. Aqui ela fica no ambiente do servidor, e o
 * front recebe só o que precisa — a URL do .glb e o texto de atribuição.
 *
 * O .glb em si NÃO passa por aqui: o CDN da Poly Pizza responde com CORS
 * liberado, então o navegador baixa direto. Isso mantém a banda deste
 * servidor perto de zero, que é o que permite o plano gratuito aguentar.
 *
 * Formato compatível com Vercel Functions e com o middleware de dev do Vite.
 */

/**
 * Teto de espera por qualquer chamada externa.
 *
 * Sem timeout, um acervo lento segura a conexão indefinidamente; várias
 * dessas e o servidor para de responder para todo mundo. Preferimos falhar
 * rápido: a cascata simplesmente segue com os outros acervos.
 */
const FETCH_TIMEOUT_MS = 4000;


import { matches, required, words } from './_relevance.js';

const API_BASE = 'https://api.poly.pizza/v1.1';

/** Modelo bom demais ou pobre demais vira nuvem feia — ver rankResults(). */
const MIN_TRIANGLES = 60;
const MAX_TRIANGLES = 250_000;

/**
 * Cache em memória do processo.
 *
 * Numa função serverless isso sobrevive só enquanto a instância estiver
 * quente, e cada instância tem o seu. Não é o cache de verdade do projeto
 * (esse é o do navegador e o do CDN, via Cache-Control abaixo) — é só para
 * não repetir a chamada num aperto de F5.
 */
const memo = new Map();
const MEMO_TTL_MS = 30 * 60 * 1000;

export default async function handler(req, res) {
  const key = process.env.POLY_PIZZA_KEY;
  if (!key) {
    return json(res, 500, {
      error: 'missing_key',
      message: 'POLY_PIZZA_KEY não está definida no ambiente.',
    });
  }

  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().slice(0, 80);

  if (!query) return json(res, 400, { error: 'missing_query' });

  const cached = memo.get(query);
  if (cached && Date.now() - cached.at < MEMO_TTL_MS) {
    return json(res, 200, cached.body, true);
  }

  try {
    const search = new URL(`${API_BASE}/search/${encodeURIComponent(query)}`);
    search.searchParams.set('Limit', '32');
    // Modelos animados têm a malha na pose de bind, que costuma ser um
    // boneco de braços abertos — péssima silhueta. Fora.
    search.searchParams.set('Animated', '0');

    const upstream = await fetch(search, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'x-auth-token': key },
    });

    if (!upstream.ok) {
      return json(res, 502, {
        error: 'upstream_error',
        status: upstream.status,
      });
    }

    const data = await upstream.json();
    const ranked = rankResults(data.results || [], query);

    if (ranked.length === 0) return json(res, 404, { error: 'not_found', query });

    // Devolvemos VÁRIOS candidatos, não o melhor. Quem escolhe é o cliente, a
    // cada pedido — é assim que "dog" traz um cachorro diferente da segunda
    // vez sem gastar uma consulta nova: a busca fica em cache, o sorteio não.
    const body = {
      query,
      results: ranked.map((model) => ({
        id: model.ID,
        title: model.Title,
        download: model.Download,
        attribution: model.Attribution,
        creator: model.Creator?.Username ?? null,
        licence: model.Licence,
        triangles: model['Tri Count'] ?? null,
      })),
    };

    memo.set(query, { at: Date.now(), body });
    return json(res, 200, body);
  } catch (error) {
    return json(res, 500, { error: 'proxy_failed', message: String(error) });
  }
}

/** Quantos candidatos devolver. Mais que isso vira payload sem virar variedade. */
const MAX_CANDIDATES = 12;

/**
 * Ordena e devolve os melhores modelos entre os até 32 resultados.
 *
 * A busca da Poly Pizza ordena por relevância textual, e o primeiro resultado
 * costuma ser bom — mas nem sempre é o melhor PARA VIRAR POEIRA. Um modelo de
 * 12 triângulos não tem superfície onde distribuir 180 mil pontos e sai
 * borrado; um de meio milhão é download grande e detalhe que a nuvem não
 * mostra. Então rankeamos por casamento de título e por densidade útil.
 */
function rankResults(results, query) {
  const usable = results.filter((model) => {
    const tris = model['Tri Count'] ?? 0;
    return model.Download && tris >= MIN_TRIANGLES && tris <= MAX_TRIANGLES;
  });

  if (usable.length === 0) return [];

  const queryWords = words(query);
  if (queryWords.length === 0) return [];

  const minimo = required(queryWords.length);
  const q = query.toLowerCase();

  // PISO DE RELEVÂNCIA. A busca da Poly Pizza é difusa e SEMPRE devolve algo:
  // pedir "zxqwvfoobar" traz uma raposa. Sem este filtro, o usuário digita
  // qualquer coisa e recebe um objeto aleatório com cara de acerto — pior que
  // um "não achei" honesto.
  //
  // O piso é PROPORCIONAL ao pedido: casar uma palavra de três não é
  // parentesco, é coincidência. Ver `api/_relevance.js`.
  const scored = [];

  for (const model of usable) {
    const title = (model.Title || '').toLowerCase();
    const casadas = matches(queryWords, words(model.Title));
    if (casadas < minimo) continue;

    // O número de palavras casadas domina tudo o mais: entre um título que
    // atende o pedido inteiro e outro que atende metade, nenhuma contagem de
    // triângulo deveria desempatar.
    let score = casadas * 1000;

    if (title === q) score += 100;
    else if (title.startsWith(q)) score += 60;
    else if (title.includes(q)) score += 30;

    // Título curto costuma ser o objeto genérico ("Cat"), não uma variação
    // específica ("Cat with hat on a skateboard").
    score += Math.max(0, 20 - title.length);

    // Faixa doce de complexidade: detalhe suficiente para a silhueta ler,
    // sem download desnecessário.
    const tris = model['Tri Count'] ?? 0;
    if (tris >= 500 && tris <= 60_000) score += 25;
    else if (tris > 60_000) score += 5;

    scored.push({ model, score });
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_CANDIDATES).map((entry) => entry.model);
}

function json(res, status, body, fromMemo = false) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN
  // guardar de verdade. Sem o max-age=0, uma correção no ranqueamento
  // continuaria servindo a resposta antiga do cache local por um dia.
  // Uma forma resolvida não muda. Deixar o CDN guardar é o que faz o custo
  // por consulta repetida cair a zero de verdade.
  res.setHeader(
    'Cache-Control',
    status === 200
      ? 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800'
      : 'no-store',
  );
  if (fromMemo) res.setHeader('X-Dustform-Cache', 'memo');
  res.end(JSON.stringify(body));
}
