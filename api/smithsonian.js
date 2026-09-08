/**
 * Busca no acervo 3D do Smithsonian Open Access.
 *
 * ~1.900 objetos, todos CC0 — e de um tipo que nenhum outro acervo tem:
 * digitalizações de peças de museu. Restos de supernova, fósseis, artefatos,
 * módulos da Apollo. É o acervo mais estreito do projeto e o mais singular.
 *
 * Medido: 19 de 20 objetos oferecem .glb, e o 3d-api.si.edu libera CORS.
 */

/**
 * Teto de espera por qualquer chamada externa.
 *
 * Sem timeout, um acervo lento segura a conexão indefinidamente; várias
 * dessas e o servidor para de responder para todo mundo. Preferimos falhar
 * rápido: a cascata simplesmente segue com os outros acervos.
 */
const FETCH_TIMEOUT_MS = 4000;


const API = 'https://api.si.edu/openaccess/api/v1.0';
const FILTER_3D = 'online_media_type:"3D Models"';
const MAX_CANDIDATES = 10;

export default async function handler(req, res) {
  const key = process.env.SMITHSONIAN_KEY;
  if (!key) {
    return json(res, 500, {
      error: 'missing_key',
      message: 'SMITHSONIAN_KEY não está definida no ambiente.',
    });
  }

  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!query) return json(res, 400, { error: 'missing_query' });

  try {
    const search = new URL(`${API}/search`);
    // O filtro de tipo é obrigatório: sem ele a busca varre os 14 milhões de
    // registros do acervo inteiro, quase nenhum com modelo 3D.
    search.searchParams.set('q', `${query} AND ${FILTER_3D}`);
    search.searchParams.set('rows', '20');
    search.searchParams.set('api_key', key);

    const upstream = await fetch(search, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!upstream.ok) {
      return json(res, 502, { error: 'upstream_error', status: upstream.status });
    }

    const data = await upstream.json();
    const rows = data?.response?.rows ?? [];

    const results = [];
    for (const row of rows) {
      const glb = findGlb(row);
      if (!glb) continue;

      // Os títulos vêm com marcação de destaque da busca ("<em>gong</em>").
      // Sem limpar, a tag apareceria literal na tela.
      const title = stripTags(row.title);

      results.push({
        id: row.id,
        title,
        download: glb,
        attribution: `"${title}", Smithsonian Open Access, CC0, https://www.si.edu/openaccess`,
        creator: 'Smithsonian',
        licence: 'CC0',
      });

      if (results.length >= MAX_CANDIDATES) break;
    }

    if (results.length === 0) return json(res, 404, { error: 'not_found', query });
    return json(res, 200, { query, results });
  } catch (error) {
    return json(res, 500, { error: 'proxy_failed', message: String(error) });
  }
}

/** Tira a marcação de destaque que a busca injeta no título. */
function stripTags(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Garimpa a URL do .glb.
 *
 * Cada objeto traz vários arquivos — usdz para o AR do iOS, zip do pacote
 * completo, tif e jpg das fotos. Só o .glb interessa, e ele fica aninhado
 * fundo na estrutura de mídia.
 */
function findGlb(row) {
  const media = row.content?.descriptiveNonRepeating?.online_media?.media ?? [];
  for (const item of media) {
    for (const resource of item.resources ?? []) {
      const url = String(resource.url ?? '');
      if (url.toLowerCase().endsWith('.glb')) return url;
    }
  }
  return null;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN
  // guardar de verdade. Sem o max-age=0, uma correção no ranqueamento
  // continuaria servindo a resposta antiga do cache local por um dia.
  // O acervo é estável e cresce devagar: vale guardar por bastante tempo.
  res.setHeader(
    'Cache-Control',
    status === 200
      ? 'public, max-age=0, s-maxage=604800, stale-while-revalidate=2592000'
      : 'no-store',
  );
  res.end(JSON.stringify(body));
}
