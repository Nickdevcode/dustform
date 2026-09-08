/**
 * Busca no acervo da Poly Haven.
 *
 * O único dos três acervos que é totalmente aberto: API pública sem chave,
 * tudo CC0 (nem crédito é exigido, embora a gente credite mesmo assim). São
 * ~520 modelos de altíssima qualidade — móveis, props, objetos de cena.
 *
 * Aqui NÃO há índice versionado como no Objaverse: o catálogo é pequeno o
 * bastante para caber em memória, e buscá-lo ao vivo significa que modelo
 * novo publicado por eles aparece sozinho, sem regerar nada.
 */

import { matches, required, words } from './_relevance.js';

/**
 * Teto de espera por qualquer chamada externa.
 *
 * Sem timeout, um acervo lento segura a conexão indefinidamente; várias
 * dessas e o servidor para de responder para todo mundo. Preferimos falhar
 * rápido: a cascata simplesmente segue com os outros acervos.
 */
const FETCH_TIMEOUT_MS = 4000;

const API = 'https://api.polyhaven.com';

/** Catálogo em memória. Vale um dia: eles publicam devagar. */
const TTL_MS = 24 * 60 * 60 * 1000;
let catalog = null;
let fetchedAt = 0;

/** Resolução das texturas a pedir. A menor: elas são descartadas de todo jeito. */
const RESOLUTION = '1k';

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);

  if (!query) return json(res, 400, { error: 'missing_query' });

  try {
    const assets = await getCatalog();
    // `ranqueados`, não `matches`: o nome curto sombrearia a função importada
    // de `_relevance.js`, que é justamente quem o `rank()` acima usa.
    const ranqueados = rank(assets, query);
    if (ranqueados.length === 0) return json(res, 404, { error: 'not_found', query });

    // Os arquivos de cada modelo vêm numa segunda chamada, então só as
    // pedimos para os poucos que sobraram do ranqueamento — e EM PARALELO.
    // Em série, seis modelos eram seis idas e voltas enfileiradas e a busca
    // inteira dependia da soma delas; agora depende só da mais lenta.
    const detailed = await Promise.all(
      ranqueados.slice(0, 6).map(async ({ id, asset }) => {
        const files = await getFiles(id);
        const node = files?.gltf?.[RESOLUTION]?.gltf;
        if (!node?.url) return null;

        return {
          id,
          title: asset.name,
          gltf: node.url,
          // Mapa "caminho relativo -> URL real". Necessário porque o .bin da
          // geometria vive numa pasta de resolução diferente da do .gltf, e a
          // resolução relativa do loader erraria o caminho.
          include: Object.fromEntries(
            Object.entries(node.include ?? {}).map(([rel, info]) => [rel, info.url]),
          ),
          attribution: buildAttribution(asset),
          creator: Object.keys(asset.authors ?? {}).join(', ') || 'Poly Haven',
          licence: 'CC0',
          polycount: asset.polycount ?? null,
        };
      }),
    );

    // A ordem do `Promise.all` é a do ranqueamento, então o filtro preserva
    // a preferência: os melhores continuam na frente.
    const results = detailed.filter(Boolean);

    if (results.length === 0) return json(res, 404, { error: 'not_found', query });
    return json(res, 200, { query, results });
  } catch (error) {
    return json(res, 502, { error: 'upstream_error', message: String(error) });
  }
}

async function getCatalog() {
  if (catalog && Date.now() - fetchedAt < TTL_MS) return catalog;

  const response = await fetch(`${API}/assets?t=models`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`assets -> HTTP ${response.status}`);

  catalog = await response.json();
  fetchedAt = Date.now();
  return catalog;
}

const filesCache = new Map();

/**
 * Nunca lança: um modelo que não respondeu é um modelo a menos, não uma busca
 * perdida. Importa mais agora que as chamadas são paralelas — num
 * `Promise.all`, uma rejeição derrubaria os outros cinco que já responderam.
 */
async function getFiles(id) {
  if (filesCache.has(id)) return filesCache.get(id);

  try {
    const response = await fetch(`${API}/files/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;

    const files = await response.json();
    filesCache.set(id, files);
    return files;
  } catch {
    return null;
  }
}

/**
 * Ranqueia por nome, tags e categorias.
 *
 * O acervo é pequeno e bem etiquetado, então a busca por tag rende muito:
 * "chair" alcança poltronas que não têm "chair" no nome. Casamos por palavra
 * inteira para não deixar "ant" alcançar "plant".
 */
function rank(assets, query) {
  const queryWords = words(query);
  if (queryWords.length === 0) return [];

  const minimo = required(queryWords.length);
  const scored = [];

  for (const [id, asset] of Object.entries(assets)) {
    const name = (asset.name || '').toLowerCase();
    const nameWords = words(asset.name);
    const tagWords = (asset.tags || []).flatMap((t) => words(t));
    const categoryWords = (asset.categories || []).flatMap((c) => words(c));

    // PISO DE RELEVÂNCIA PROPORCIONAL, contado sobre tudo que descreve o
    // modelo. Aqui ele importa ainda mais que nos outros acervos, porque as
    // tags casam adjetivo: pedir "red blood cell" trazia "Food Apple 01" e um
    // extintor coreano, os dois etiquetados como `red`. Uma palavra de três
    // não é parentesco.
    const todas = new Set([...nameWords, ...tagWords, ...categoryWords]);
    const casadas = matches(queryWords, todas);
    if (casadas < minimo) continue;

    // O número de palavras casadas domina: o modelo que atende o pedido
    // inteiro fica na frente de qualquer um que atenda metade.
    let score = casadas * 1000;

    for (const word of queryWords) {
      if (name === word) score += 100;
      else if (nameWords.includes(word)) score += 55;
      if (tagWords.includes(word)) score += 40;
      if (categoryWords.includes(word)) score += 25;
    }

    // Poly Haven é acervo de alta fidelidade; modelos muito densos rendem
    // download grande sem ganho visível numa nuvem de partículas. O bônus só
    // entra DEPOIS do piso — quando ele era somado antes, todo modelo com
    // polycount razoável ganhava pontos em qualquer busca, e pedir "iphone"
    // trazia uma poltrona.
    const poly = asset.polycount ?? 0;
    if (poly > 0 && poly <= 80_000) score += 10;

    scored.push({ id, asset, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/** CC0 dispensa atribuição — creditamos assim mesmo, porque é justo. */
function buildAttribution(asset) {
  const authors = Object.keys(asset.authors ?? {}).join(', ');
  return `"${asset.name}" por ${authors || 'Poly Haven'}, https://polyhaven.com, CC0`;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN
  // guardar de verdade. Sem o max-age=0, uma correção no ranqueamento
  // continuaria servindo a resposta antiga do cache local por um dia.
  res.setHeader(
    'Cache-Control',
    status === 200 ? 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800' : 'no-store',
  );
  res.end(JSON.stringify(body));
}
