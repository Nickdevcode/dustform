/**
 * Busca no índice do Objaverse (Allen Institute for AI).
 *
 * Diferente do proxy da Poly Pizza, aqui não há API externa nem chave: o
 * índice é um arquivo estático gerado por `npm run build:index` e servido
 * daqui. Custo por consulta: zero, para sempre.
 *
 * Os .glb ficam no Hugging Face e o navegador baixa direto — CORS verificado.
 */

import index from './data/objaverse-index.json' with { type: 'json' };
import { matches, required, singular, words } from './_relevance.js';

const GLB_BASE =
  'https://huggingface.co/datasets/allenai/objaverse/resolve/main/glbs';

/** Nomes de licença do Sketchfab (origem dos objetos) para texto legível. */
const LICENSES = {
  by: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  'by-sa': { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  'by-nd': { name: 'CC BY-ND 4.0', url: 'https://creativecommons.org/licenses/by-nd/4.0/' },
  'by-nc': { name: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/' },
  'by-nc-sa': { name: 'CC BY-NC-SA 4.0', url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' },
  'by-nc-nd': { name: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' },
  cc0: { name: 'CC0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
};

export default function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const query = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);

  if (!query) return json(res, 400, { error: 'missing_query' });

  const category = findCategory(query);
  if (!category) return json(res, 404, { error: 'not_found', query });

  const results = index[category].map((entry) => ({
    id: entry.p,
    title: entry.n || category,
    download: `${GLB_BASE}/${entry.p}.glb`,
    attribution: buildAttribution(entry),
    creator: entry.a,
    licence: LICENSES[entry.l]?.name ?? entry.l,
  }));

  return json(res, 200, { query, category, results });
}

/**
 * Acha a categoria LVIS correspondente ao termo.
 *
 * Em degraus, do mais preciso ao mais frouxo: chave exata, chave no singular
 * e, por último, casamento por palavra — que é o que faz "gravy boat" ser
 * alcançável por "boat", sem que "ant" alcance "plant".
 *
 * O último degrau é o perigoso, e por isso ele é PROPORCIONAL ao pedido: para
 * três palavras, casar uma só não é achar, é tropeçar. Antes disto,
 * "arthur morgan hat" trazia "Summer Hat" e "Safari Hat" com ar de acerto.
 * Entre as que passam do piso, ganha a categoria que casa mais palavras.
 */
function findCategory(query) {
  if (index[query]) return query;

  const singularizada = singular(query);
  if (index[singularizada]) return singularizada;

  const queryWords = words(query);
  if (queryWords.length === 0) return null;

  const minimo = required(queryWords.length);
  let melhor = null;
  let melhorCasadas = 0;

  for (const category of Object.keys(index)) {
    const casadas = matches(queryWords, words(category));
    if (casadas < minimo || casadas <= melhorCasadas) continue;

    melhor = category;
    melhorCasadas = casadas;
    // Nenhuma categoria pode casar mais palavras do que o pedido inteiro.
    if (casadas === queryWords.length) break;
  }

  return melhor;
}

/**
 * Monta o crédito.
 *
 * A maioria dos objetos do Objaverse é CC-BY, que exige nomear o autor e a
 * licença. O índice só guarda modelos que têm essas duas informações — sem
 * elas o modelo é descartado no build, porque não haveria como usá-lo.
 */
function buildAttribution(entry) {
  const license = LICENSES[entry.l];
  const parts = [`"${entry.n}" por ${entry.a}`];
  if (entry.u) parts.push(entry.u);
  parts.push(`Licença ${license?.name ?? entry.l}`);
  if (license?.url) parts.push(license.url);
  return parts.join(', ');
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // max-age=0 obriga o navegador a revalidar; s-maxage deixa o CDN
  // guardar de verdade. Sem o max-age=0, uma correção no ranqueamento
  // continuaria servindo a resposta antiga do cache local por um dia.
  // O índice é estático: uma resposta vale por muito tempo.
  res.setHeader(
    'Cache-Control',
    status === 200 ? 'public, max-age=0, s-maxage=604800' : 'no-store',
  );
  res.end(JSON.stringify(body));
}
