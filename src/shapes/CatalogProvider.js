import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Poly Pizza: ~10 mil modelos low-poly, busca por texto livre.
 *
 * O `search` fala com o nosso proxy (que tem a chave); o `load` baixa o .glb
 * direto do CDN deles, que responde com CORS liberado. O arquivo — que pode
 * passar de 1 MB — nunca atravessa a nossa hospedagem.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const catalogProvider = {
  name: 'poly pizza',

  async search(query, signal) {
    const response = await fetch(`/api/shape?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results } = await response.json();
    return (results ?? []).map((model) => ({
      key: `poly:${model.id}`,
      source: 'poly pizza',
      label: model.title,
      credit: model.attribution,
      payload: { url: model.download },
    }));
  },

  load(candidate, count) {
    return samplePointsFromUrl({ url: candidate.payload.url }, count);
  },
};
