/**
 * Busca e download no Sketchfab — o maior acervo do projeto (1 milhão+ de
 * modelos Creative Commons).
 *
 * Duas rotas numa: `?q=termo` busca, `?uid=xxx` resolve a URL de download.
 * Elas são separadas porque as URLs do Sketchfab são assinadas e expiram em
 * 300 segundos — resolver todas na busca gastaria chamadas autenticadas em
 * modelos que o sorteio nunca vai escolher, e metade delas teria vencido
 * antes de ser usada.
 *
 * Só o download precisa de token; a busca é pública (medido).
 */

/**
 * Teto de espera por qualquer chamada externa.
 *
 * Sem timeout, um acervo lento segura a conexão indefinidamente; várias
 * dessas e o servidor para de responder para todo mundo. Preferimos falhar
 * rápido: a cascata simplesmente segue com os outros acervos.
 */
const FETCH_TIMEOUT_MS = 4000;


const API = 'https://api.sketchfab.com/v3';

/**
 * Teto de tamanho do .glb.
 *
 * Medido em 240 resultados reais: a mediana é 19 MB e a cauda chega a 452 MB.
 * Baixar isso para virar poeira trava a aba e não melhora a silhueta. Em 8 MB
 * sobram ~34% dos resultados — suficiente para variedade — e o filtro sai de
 * graça, porque a busca informa o tamanho antes do download.
 */
const MAX_GLB_BYTES = 8 * 1024 * 1024;
const MAX_CANDIDATES = 12;

export default async function handler(req, res) {
  const token = process.env.SKETCHFAB_TOKEN;
  const url = new URL(req.url, 'http://localhost');
  const uid = url.searchParams.get('uid');

  if (uid) return resolveDownload(res, uid, token);

  const query = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!query) return json(res, 400, { error: 'missing_query' });

  try {
    const search = new URL(`${API}/search`);
    search.searchParams.set('type', 'models');
    search.searchParams.set('q', query);
    search.searchParams.set('downloadable', 'true');
    search.searchParams.set('count', '24');

    // A busca não exige autenticação — verificado. Mandamos o token quando
    // ele existe apenas para cair na cota autenticada, que é mais folgada.
    const upstream = await fetch(search, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: token ? { Authorization: `Token ${token}` } : {},
    });
    if (!upstream.ok) {
      return json(res, 502, { error: 'upstream_error', status: upstream.status });
    }

    const data = await upstream.json();
    const results = (data.results ?? [])
      .filter((model) => {
        const size = model.archives?.glb?.size;
        return size && size <= MAX_GLB_BYTES;
      })
      .slice(0, MAX_CANDIDATES)
      .map((model) => ({
        uid: model.uid,
        title: model.name,
        attribution: buildAttribution(model),
        creator: model.user?.displayName ?? model.user?.username ?? null,
        licence: model.license?.label ?? null,
        sizeMb: +(model.archives.glb.size / 1e6).toFixed(1),
        faces: model.faceCount ?? null,
      }));

    if (results.length === 0) return json(res, 404, { error: 'not_found', query });
    return json(res, 200, { query, results });
  } catch (error) {
    return json(res, 500, { error: 'proxy_failed', message: String(error) });
  }
}

/**
 * Troca um uid por uma URL de download temporária.
 *
 * A resposta NÃO é cacheável: a URL vem assinada e morre em 5 minutos.
 * Guardá-la serviria um link vencido no pedido seguinte.
 */
async function resolveDownload(res, uid, token) {
  if (!token) {
    return json(res, 500, {
      error: 'missing_token',
      message: 'SKETCHFAB_TOKEN não está definida no ambiente.',
    });
  }

  try {
    const upstream = await fetch(`${API}/models/${encodeURIComponent(uid)}/download`, {
      headers: { Authorization: `Token ${token}` },
    });
    if (!upstream.ok) {
      return json(res, 502, { error: 'download_failed', status: upstream.status });
    }

    const data = await upstream.json();
    if (!data.glb?.url) return json(res, 404, { error: 'no_glb', uid });

    return json(res, 200, { url: data.glb.url, expires: data.glb.expires }, true);
  } catch (error) {
    return json(res, 500, { error: 'proxy_failed', message: String(error) });
  }
}

/** CC exige nomear autor e licença; o Sketchfab entrega os dois na busca. */
function buildAttribution(model) {
  const author = model.user?.displayName ?? model.user?.username ?? 'desconhecido';
  const license = model.license?.label ?? 'Creative Commons';

  const parts = [`"${model.name}" por ${author}`];
  if (model.user?.profileUrl) parts.push(model.user.profileUrl);
  parts.push(license);
  if (model.viewerUrl) parts.push(model.viewerUrl);
  return parts.join(', ');
}

function json(res, status, body, noStore = false) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN
  // guardar de verdade. Sem o max-age=0, uma correção no ranqueamento
  // continuaria servindo a resposta antiga do cache local por um dia.
  res.setHeader(
    'Cache-Control',
    noStore || status !== 200
      ? 'no-store'
      : 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800',
  );
  res.end(JSON.stringify(body));
}
