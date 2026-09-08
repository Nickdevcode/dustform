import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Sketchfab: o maior acervo do projeto, 1 milhão+ de modelos Creative Commons.
 *
 * É o único provider com carregamento em DOIS passos. A busca devolve só o
 * uid; a URL do arquivo é pedida no momento do `load`, porque ela vem
 * assinada e expira em 5 minutos. Resolver todas de uma vez na busca
 * queimaria chamadas autenticadas em modelos que nunca seriam escolhidos, e
 * as poucas usadas já teriam vencido.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const sketchfabProvider = {
  name: 'sketchfab',

  async search(query, signal) {
    const response = await fetch(`/api/sketchfab?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results } = await response.json();
    return (results ?? []).map((model) => ({
      key: `sketchfab:${model.uid}`,
      source: 'sketchfab',
      label: model.title,
      credit: model.attribution,
      payload: { uid: model.uid },
    }));
  },

  async load(candidate, count) {
    const response = await fetch(
      `/api/sketchfab?uid=${encodeURIComponent(candidate.payload.uid)}`,
    );
    if (!response.ok) throw new Error(`download falhou (${response.status})`);

    const { url } = await response.json();
    if (!url) throw new Error('o Sketchfab não devolveu url de glb');

    return samplePointsFromUrl({ url }, count);
  },
};
