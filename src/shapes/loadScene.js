import { LoadingManager, Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { geometryOnly } from './geometryOnly.js';
import { download } from './glb.js';

/**
 * "Este endereço, neste formato" -> um objeto 3D pronto para amostrar.
 *
 * Existe para ter UMA descrição de como cada acervo carrega, usável dos dois
 * lados da fronteira do worker: `sampler.worker.js` chama isto, e o plano B
 * na thread principal chama exatamente o mesmo. Duas cópias divergiriam — e
 * quando divergissem, a diferença só apareceria no navegador que caiu no
 * plano B, que é o mais difícil de reproduzir.
 *
 * Três formatos, e cada um está aqui por um motivo diferente:
 *
 *   glb   o caso comum. Tudo embutido num arquivo, nada a resolver.
 *   stl   o Thingiverse. Geometria pura, sem cena — o embrulho numa Mesh é
 *         para o amostrador, que só sabe percorrer objetos.
 *   gltf  a Poly Haven, que separa geometria de textura em arquivos. É a
 *         única que precisa de um LoadingManager, e é a única que economiza
 *         BANDA de verdade (ver a nota do pixel transparente).
 */

/** Teto de espera do caminho que baixa por conta própria (o da Poly Haven). */
const LOAD_TIMEOUT_MS = 12_000;

/** 1×1 transparente. Substitui qualquer textura pedida pelo .gltf. */
const BLANK_PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const gltfLoader = new GLTFLoader().register(geometryOnly);
const stlLoader = new STLLoader();

/**
 * @param {object} pedido
 * @param {string} pedido.url
 * @param {'glb'|'stl'|'gltf'} pedido.formato
 * @param {Record<string, string>} [pedido.include] mapa de arquivos da Poly Haven
 * @returns {Promise<import('three').Object3D>}
 */
export async function loadScene({ url, formato = 'glb', include }) {
  if (formato === 'stl') {
    // STL não tem cena nem nós. A Mesh é embrulho, não desenho: ela nunca é
    // renderizada, só percorrida.
    return new Mesh(stlLoader.parse(await download(url)));
  }

  if (formato === 'gltf') return loadGltfSeparado(url, include ?? {});

  return parseGlb(await download(url));
}

function parseGlb(buffer) {
  return new Promise((resolve, reject) => {
    // parse() com path vazio: o GLB traz tudo embutido, não há recurso
    // externo a resolver.
    gltfLoader.parse(buffer, '', (resultado) => resolve(resultado.scene), reject);
  });
}

/**
 * O caminho da Poly Haven, onde o modelo é um .gltf que aponta para um .bin
 * (a geometria) e vários .jpg (as texturas).
 *
 * Isso vira uma vantagem: como só amostramos geometria, interceptamos o
 * carregamento e trocamos toda textura por um pixel transparente. O download
 * cai de ~700 KB para ~83 KB, e nada do que é descartado chega a trafegar.
 */
function loadGltfSeparado(url, include) {
  const manager = new LoadingManager();
  manager.setURLModifier((pedido) => {
    // O .bin da geometria mora numa pasta de resolução diferente da do
    // .gltf, então a resolução relativa do loader erraria o caminho. O mapa
    // `include` veio da API justamente para corrigir isso.
    for (const [relativo, real] of Object.entries(include)) {
      if (pedido.endsWith(relativo)) return real;
    }
    // Textura não vira partícula: cortamos antes de sair da máquina. O
    // plugin `geometryOnly` já impede que ela seja PEDIDA; isto continua
    // aqui como rede de segurança para extensões que peçam por outro
    // caminho — e porque é o que garante que nenhum byte de JPG trafegue.
    if (/\.(jpe?g|png|webp|ktx2?)(\?|$)/i.test(pedido)) return BLANK_PIXEL;
    return pedido;
  });

  const loader = new GLTFLoader(manager).register(geometryOnly);

  // Este loader baixa por conta própria, então o teto de tempo mora aqui —
  // o `download`, que carrega o dele, não participa deste caminho.
  let relogio = 0;
  const limite = new Promise((_, reject) => {
    relogio = setTimeout(() => reject(new Error('o modelo demorou demais')), LOAD_TIMEOUT_MS);
  });

  const carga = new Promise((resolve, reject) => {
    loader.load(url, (resultado) => resolve(resultado.scene), undefined, reject);
  });

  return Promise.race([carga, limite]).finally(() => clearTimeout(relogio));
}
