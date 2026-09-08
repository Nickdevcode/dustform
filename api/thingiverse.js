/**
 * Busca no Thingiverse — o acervo de impressão 3D.
 *
 * Traz duas coisas que nenhum outro acervo tem: escala (são milhões de
 * modelos) e um formato que cai como uma luva aqui. STL é geometria pura,
 * sem textura, sem material, sem PBR — exatamente e somente o que a nuvem de
 * partículas consome. Os arquivos ficam em 0,3–3 MB, contra a mediana de
 * 19 MB do Sketchfab.
 *
 * Custo da integração: a licença e a lista de arquivos vivem em endpoints
 * separados da busca, então cada candidato exige duas chamadas extras. Por
 * isso resolvemos poucos por vez, em paralelo.
 */

import { looksAccessory, matches, required, words } from './_relevance.js';

/**
 * Teto de espera por qualquer chamada externa.
 *
 * Sem timeout, um acervo lento segura a conexão indefinidamente; várias
 * dessas e o servidor para de responder para todo mundo. Preferimos falhar
 * rápido: a cascata simplesmente segue com os outros acervos.
 */
const FETCH_TIMEOUT_MS = 4000;


const API = 'https://api.thingiverse.com';

/** Quantos candidatos resolver por busca. Cada um custa 2 chamadas. */
const RESOLVE_COUNT = 6;

/** Teto do STL. Os arquivos daqui são pequenos; isto é só uma trava de segurança. */
const MAX_STL_BYTES = 12 * 1024 * 1024;

export default async function handler(req, res) {
  const token = process.env.THINGIVERSE_TOKEN;
  if (!token) {
    return json(res, 500, {
      error: 'missing_token',
      message: 'THINGIVERSE_TOKEN não está definida no ambiente.',
    });
  }

  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!query) return json(res, 400, { error: 'missing_query' });

  const auth = { Authorization: `Bearer ${token}` };

  try {
    const search = new URL(`${API}/search/${encodeURIComponent(query)}`);
    search.searchParams.set('type', 'things');
    search.searchParams.set('per_page', '20');

    const upstream = await fetch(search, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: auth });
    if (!upstream.ok) {
      return json(res, 502, { error: 'upstream_error', status: upstream.status });
    }

    const data = await upstream.json();
    const hits = ranquear(query, data.hits ?? []).slice(0, RESOLVE_COUNT);
    if (hits.length === 0) return json(res, 404, { error: 'not_found', query });

    // Resolvidos em paralelo: em série, seis modelos custariam doze idas e
    // voltas enfileiradas e a busca passaria de dois segundos.
    const settled = await Promise.allSettled(
      hits.map((hit) => resolveThing(hit, auth)),
    );

    const results = settled
      .filter((r) => r.status === 'fulfilled' && r.value)
      .map((r) => r.value);

    if (results.length === 0) return json(res, 404, { error: 'not_found', query });
    return json(res, 200, { query, results });
  } catch (error) {
    return json(res, 500, { error: 'proxy_failed', message: String(error) });
  }
}

/**
 * Aplica o piso de relevância e ordena antes de gastar chamadas.
 *
 * Este acervo era o único sem piso nenhum: pegava os seis primeiros que a
 * busca do Thingiverse devolvesse, na ordem dela — que é ordenada por
 * popularidade, não por parecença. É de longe o maior dos seis acervos e por
 * isso o que mais empurra ruído para dentro do sorteio.
 *
 * Duas regras, e nenhuma delas descarta por conta própria mais do que o piso
 * já descartaria:
 *
 *   PISO  o mesmo dos outros acervos (`required`): com duas ou mais palavras
 *         no pedido, casar uma só não é achar.
 *   ORDEM mais palavras casadas primeiro; e o que parece ACESSÓRIO do objeto
 *         desce. Sendo um acervo de impressão 3D, "esp32" traz seis caixinhas
 *         de esp32 antes de qualquer esp32 — e as seis casavam o piso.
 *
 * Ordenar (em vez de cortar) o acessório é deliberado: a lista continua
 * inteira para a peneira julgar, mas os candidatos que ela vai aprovar estão
 * dentro dos seis que a gente se dá ao trabalho de resolver.
 */
function ranquear(query, hits) {
  const queryWords = words(query);
  if (queryWords.length === 0) return hits;

  const minimo = required(queryWords.length);

  return hits
    .map((hit) => {
      const candidateWords = words(hit.name ?? '');
      return {
        hit,
        casadas: matches(queryWords, candidateWords),
        acessorio: looksAccessory(queryWords, candidateWords),
      };
    })
    .filter((item) => item.casadas >= minimo)
    .sort((a, b) => {
      if (a.acessorio !== b.acessorio) return a.acessorio ? 1 : -1;
      return b.casadas - a.casadas;
    })
    .map((item) => item.hit);
}

/**
 * Junta detalhe (licença) e arquivos (o STL) de um thing.
 *
 * A busca não devolve nenhum dos dois — sem a licença não há como creditar,
 * e sem a lista de arquivos não há o que baixar.
 */
async function resolveThing(hit, auth) {
  const [detail, files] = await Promise.all([
    fetch(`${API}/things/${hit.id}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: auth }).then(okJson),
    fetch(`${API}/things/${hit.id}/files`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: auth }).then(okJson),
  ]);

  if (!detail || !Array.isArray(files)) return null;

  const stl = pickLargestStl(files);
  if (!stl) return null;

  const creator = detail.creator?.name ?? hit.creator?.name ?? 'desconhecido';
  const license = detail.license ?? 'ver página do modelo';

  return {
    id: String(hit.id),
    title: detail.name ?? hit.name,
    // direct_url baixa sem autenticação e com CORS liberado (medido), então
    // o arquivo vai do Thingiverse direto para o navegador.
    download: stl.direct_url ?? stl.download_url,
    attribution: `"${detail.name ?? hit.name}" por ${creator}, ${detail.public_url ?? hit.public_url}, ${license}`,
    creator,
    licence: license,
    sizeMb: +((stl.size ?? 0) / 1e6).toFixed(2),
  };
}

/**
 * Escolhe o maior STL do conjunto.
 *
 * Modelos de impressão vêm fatiados em peças — o dragão de teste tinha asa,
 * cauda, cabeça e corpo em arquivos separados. Juntar todos daria uma
 * bagunça: as peças vêm dispostas para caber na mesa de impressão, não
 * montadas. A maior costuma ser o corpo, e sozinha ela lê como o objeto.
 */
function pickLargestStl(files) {
  const stls = files.filter((f) => {
    const isStl = /\.stl$/i.test(f.name ?? '');
    const size = f.size ?? 0;
    return isStl && size > 0 && size <= MAX_STL_BYTES;
  });

  if (stls.length === 0) return null;
  return stls.reduce((maior, atual) => (atual.size > maior.size ? atual : maior));
}

async function okJson(response) {
  if (!response.ok) return null;
  return response.json();
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN guardar.
  res.setHeader(
    'Cache-Control',
    status === 200
      ? 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800'
      : 'no-store',
  );
  res.end(JSON.stringify(body));
}
