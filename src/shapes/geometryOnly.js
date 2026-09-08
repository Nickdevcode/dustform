import { MeshBasicMaterial } from 'three';

/**
 * Plugin do GLTFLoader que pula materiais e texturas inteiros.
 *
 * Uma nuvem de partículas consome geometria e mais nada — cor, mapa normal e
 * PBR são descartados no `sampleSurface` logo em seguida. Mas o loader não
 * sabe disso: ele decodifica cada imagem embutida no .glb antes de chamar o
 * `onLoad`, e num modelo com quatro texturas 2K isso são centenas de
 * milissegundos gastos para produzir algo que a gente joga fora no quadro
 * seguinte.
 *
 * O gancho `loadMaterial` do `_invokeOne` curto-circuita o caminho inteiro:
 * quem devolve material não pede textura. Um único material compartilhado
 * serve para todas as malhas, porque nenhuma delas vai ser renderizada.
 *
 * Isto NÃO economiza banda — as texturas viajam dentro do próprio .glb, que
 * já foi baixado. Quem economiza banda é o truque do `PolyHavenProvider`, que
 * dá para fazer lá porque os arquivos de lá são separados.
 */

const SHARED_MATERIAL = new MeshBasicMaterial();

/** @param {import('three/addons/loaders/GLTFLoader.js').GLTFParser} _parser */
export function geometryOnly(_parser) {
  return {
    name: 'DUSTFORM_geometry_only',
    loadMaterial: () => Promise.resolve(SHARED_MATERIAL),
  };
}
