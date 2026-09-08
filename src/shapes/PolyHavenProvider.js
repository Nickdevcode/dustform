import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Poly Haven: ~520 modelos CC0 de alta fidelidade.
 *
 * Diferente dos outros acervos, aqui o modelo não é um .glb único — é um
 * .gltf que aponta para um .bin (a geometria) e vários .jpg (as texturas).
 * O carregamento em vários arquivos, e o truque de trocar cada textura por um
 * pixel transparente antes que ela saia da máquina, moram em `loadScene.js`
 * sob o formato `gltf`.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const polyHavenProvider = {
  name: 'poly haven',

  async search(query, signal) {
    const response = await fetch(`/api/polyhaven?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results } = await response.json();
    return (results ?? []).map((model) => ({
      key: `polyhaven:${model.id}`,
      source: 'poly haven',
      label: model.title,
      credit: model.attribution,
      payload: { gltf: model.gltf, include: model.include },
    }));
  },

  load(candidate, count) {
    const { gltf, include } = candidate.payload;
    // `include` é o mapa de arquivos que a API mandou: o .bin da geometria
    // mora numa pasta de resolução diferente da do .gltf, e sem ele a
    // resolução relativa do loader erraria o caminho.
    return samplePointsFromUrl({ url: gltf, formato: 'gltf', include }, count);
  },
};
