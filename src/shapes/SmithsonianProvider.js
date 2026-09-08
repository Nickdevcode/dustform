import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Smithsonian Open Access: ~1.900 digitalizações de peças de museu, CC0.
 *
 * O acervo mais estreito e o mais singular do projeto — restos de supernova,
 * fósseis, artefatos, hardware da Apollo. Não vai te dar um cachorro comum,
 * mas é o único lugar que tem um crânio de tiranossauro escaneado.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const smithsonianProvider = {
  name: 'smithsonian',

  async search(query, signal) {
    const response = await fetch(`/api/smithsonian?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results } = await response.json();
    return (results ?? []).map((model) => ({
      key: `smithsonian:${model.id}`,
      source: 'smithsonian',
      label: model.title,
      credit: model.attribution,
      payload: { url: model.download },
    }));
  },

  load(candidate, count) {
    return samplePointsFromUrl({ url: candidate.payload.url }, count);
  },
};
