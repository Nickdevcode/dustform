import {
  BoxGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  IcosahedronGeometry,
  Mesh,
  OctahedronGeometry,
  RingGeometry,
  SphereGeometry,
  TorusGeometry,
  TorusKnotGeometry,
} from 'three';
import { sampleSurface } from './sampling.js';

/**
 * Biblioteca local de formas geométricas.
 *
 * Degrau grátis e instantâneo: quem pede "cubo" nunca toca a rede. Também é o
 * banco de provas do pipeline — se uma primitiva daqui vira poeira
 * corretamente, um .glb baixado também vai, porque percorre o mesmo caminho.
 */

const CATALOG = [
  { id: 'esfera', build: () => new SphereGeometry(1, 64, 48), terms: ['esfera', 'bola', 'sphere', 'ball', 'planeta', 'lua'] },
  { id: 'cubo', build: () => new BoxGeometry(1.4, 1.4, 1.4, 24, 24, 24), terms: ['cubo', 'caixa', 'box', 'cube', 'bloco', 'dado'] },
  { id: 'torus', build: () => new TorusGeometry(1, 0.4, 32, 96), terms: ['torus', 'toro', 'rosquinha', 'donut', 'argola'] },
  { id: 'no', build: () => new TorusKnotGeometry(0.9, 0.28, 200, 32), terms: ['no', 'knot', 'trevo', 'torusknot'] },
  { id: 'cone', build: () => new ConeGeometry(1, 1.8, 64, 32), terms: ['cone', 'piramide', 'pyramid', 'funil'] },
  { id: 'cilindro', build: () => new CylinderGeometry(0.8, 0.8, 1.8, 64, 24), terms: ['cilindro', 'cylinder', 'tubo', 'pilar'] },
  { id: 'capsula', build: () => new CapsuleGeometry(0.7, 1.2, 24, 48), terms: ['capsula', 'capsule', 'pilula'] },
  { id: 'cristal', build: () => new IcosahedronGeometry(1.3, 0), terms: ['icosaedro', 'icosahedron', 'diamante', 'gema', 'cristal', 'joia'] },
  { id: 'octaedro', build: () => new OctahedronGeometry(1.4, 0), terms: ['octaedro', 'octahedron', 'losango'] },
  { id: 'dodecaedro', build: () => new DodecahedronGeometry(1.3, 0), terms: ['dodecaedro', 'dodecahedron', 'poliedro', 'd12'] },
  { id: 'disco', build: () => new RingGeometry(0.7, 1.4, 96, 8), terms: ['disco', 'ring', 'coroa', 'orbita', 'portal'] },
];

const INDEX = new Map();
for (const entry of CATALOG) {
  for (const term of entry.terms) INDEX.set(term, entry);
}

/** @type {import('./ShapeProvider.js').Provider} */
export const primitiveLibrary = {
  name: 'primitivas',

  // Sem `signal`: não há rede a cancelar aqui.
  async search(query) {
    const entry = INDEX.get(query) ?? INDEX.get(query.split(' ').pop());
    if (!entry) return [];
    // Uma primitiva é única: não há variação a sortear, e nem deveria haver —
    // "cubo" tem que trazer um cubo.
    return [{ key: `primitive:${entry.id}`, source: 'primitivas', label: entry.id, payload: { id: entry.id } }];
  },

  async load(candidate, count) {
    const entry = CATALOG.find((e) => e.id === candidate.payload.id);
    const geometry = entry.build();
    const points = sampleSurface(new Mesh(geometry), count);
    geometry.dispose();
    return points;
  },
};

export const knownTerms = CATALOG.map((entry) => entry.terms[0]);
