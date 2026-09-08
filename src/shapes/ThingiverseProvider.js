import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Thingiverse: o acervo de impressão 3D, com milhões de modelos.
 *
 * É o único provider que não carrega glTF. STL é geometria pura — sem
 * textura, sem material, sem cena — que é exatamente o que a nuvem consome.
 * O embrulho numa Mesh, que o amostrador exige, mora em `loadScene.js` junto
 * com os outros formatos.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const thingiverseProvider = {
  name: 'thingiverse',

  async search(query, signal) {
    const response = await fetch(`/api/thingiverse?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results } = await response.json();
    return (results ?? []).map((model) => ({
      key: `thingiverse:${model.id}`,
      source: 'thingiverse',
      label: model.title,
      credit: model.attribution,
      payload: { url: model.download },
    }));
  },

  load(candidate, count) {
    // STL não carrega escala nem orientação padronizadas — cada autor modela
    // no tamanho da própria impressora. A normalização em `sampleSurface`
    // resolve isso do mesmo jeito que resolve para os glTF.
    return samplePointsFromUrl({ url: candidate.payload.url, formato: 'stl' }, count);
  },
};
