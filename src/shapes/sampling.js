import { Box3, Mesh, Vector3 } from 'three';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Raio alvo da forma normalizada. Casado com a distância da câmera no Stage. */
const FIT_RADIUS = 1.9;

/**
 * De que malha veio cada nuvem — para o HUD, e só para ele.
 *
 * `WeakMap` chaveado pelo próprio `Float32Array` da nuvem. Duas razões, e a
 * segunda é a que decide:
 *
 * 1. Nada de assinatura nova. `sampleSurface` continua devolvendo a nuvem, e
 *    os quatro chamadores continuam iguais. Trocar o retorno por um objeto
 *    para carregar dois inteiros de diagnóstico contaminaria o `load` de
 *    todos os providers e o cache do resolver.
 * 2. Nada de vazamento. A entrada morre junto com a nuvem que a nomeia —
 *    inclusive quando o LRU do resolver despeja uma forma antiga.
 *
 * É observação, nunca estado: quem lê daqui tem que aguentar `undefined`.
 */
export const cloudStats = new WeakMap();

/**
 * Converte qualquer objeto 3D (uma primitiva ou um .glb inteiro) numa nuvem
 * de `count` pontos distribuídos pela SUPERFÍCIE, já normalizada e ordenada.
 *
 * @param {import('three').Object3D} root
 * @param {number} count
 * @returns {Float32Array} count*3 posições
 */
export function sampleSurface(root, count) {
  const geometry = flattenToSingleGeometry(root);
  if (!geometry) {
    throw new Error('Nenhuma malha encontrada no objeto para amostrar.');
  }

  const iniciado = performance.now();
  const vertices = geometry.getAttribute('position').count;

  // O sampler pondera por área do triângulo: faces grandes recebem mais
  // pontos. Sem isso, um modelo com muitos triângulos pequenos num detalhe
  // concentraria a poeira ali e deixaria o corpo do objeto vazio.
  const sampler = new MeshSurfaceSampler(new Mesh(geometry)).build();

  const positions = new Float32Array(count * 3);
  const point = new Vector3();

  for (let i = 0; i < count; i++) {
    sampler.sample(point);
    positions[i * 3] = point.x;
    positions[i * 3 + 1] = point.y;
    positions[i * 3 + 2] = point.z;
  }

  geometry.dispose();

  normalize(positions);
  const nuvem = sortByMorton(positions);

  cloudStats.set(nuvem, {
    // A malha ORIGINAL, antes de virar poeira. É o número que responde
    // "quanta geometria coube nestas partículas": um modelo de 900 triângulos
    // e um de 400 mil viram a mesma nuvem, e só aqui a diferença aparece.
    vertices,
    triangulos: Math.floor(vertices / 3),
    particulas: count,
    ms: Math.round(performance.now() - iniciado),
  });

  return nuvem;
}

/**
 * Achata a árvore num único BufferGeometry em espaço de mundo.
 *
 * Reduz tudo a `position` não-indexado antes de mesclar: geometrias de um
 * .glb chegam com conjuntos de atributos diferentes (uma tem uv2, outra tem
 * cor, outra é indexada) e `mergeGeometries` recusa qualquer divergência.
 * Como só vamos amostrar pontos, o resto é peso morto.
 */
function flattenToSingleGeometry(root) {
  root.updateWorldMatrix(true, true);

  const parts = [];
  root.traverse((node) => {
    if (!node.isMesh || !node.geometry) return;

    // `toNonIndexed()` numa geometria que já não é indexada avisa no console
    // e clona à toa — e a maioria dos STL cai exatamente nesse caso. O clone
    // continua sendo necessário porque logo abaixo apagamos atributos e
    // aplicamos a matriz, e nada disso pode tocar a geometria original.
    const geometry = node.geometry.index
      ? node.geometry.toNonIndexed()
      : node.geometry.clone();
    for (const name of Object.keys(geometry.attributes)) {
      if (name !== 'position') geometry.deleteAttribute(name);
    }
    geometry.applyMatrix4(node.matrixWorld);
    geometry.clearGroups();
    parts.push(geometry);
  });

  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];

  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged;
}

/**
 * Centraliza no meio da caixa envolvente e escala para um raio conhecido.
 *
 * Centralizar pela CAIXA e não pelo centro de massa é deliberado: um modelo
 * com uma base densa (um busto, um carro) tem o centro de massa embaixo, e
 * centralizar por ele deixa o objeto pendurado acima da tela.
 */
function normalize(positions) {
  const box = new Box3();
  const v = new Vector3();

  for (let i = 0; i < positions.length; i += 3) {
    box.expandByPoint(v.set(positions[i], positions[i + 1], positions[i + 2]));
  }

  const center = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  const largest = Math.max(size.x, size.y, size.z) || 1;
  const scale = (FIT_RADIUS * 2) / largest;

  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - center.x) * scale;
    positions[i + 1] = (positions[i + 1] - center.y) * scale;
    positions[i + 2] = (positions[i + 2] - center.z) * scale;
  }
}

/**
 * Ordena os pontos por curva de Morton (Z-order).
 *
 * ESTE É O DETALHE QUE FAZ O MORPH FUNCIONAR. A partícula de índice i viaja
 * do ponto i da forma antiga para o ponto i da forma nova. Se as duas nuvens
 * estiverem em ordem arbitrária, cada partícula atravessa a tela até um
 * destino sem relação com sua origem, e a transição vira ruído embolado.
 *
 * Morton mapeia posição 3D em um índice 1D preservando vizinhança: pontos
 * próximos no espaço caem próximos no array. Com as duas formas ordenadas
 * pela mesma curva, cada partícula encontra um alvo perto de onde já estava,
 * e o enxame parece se reorganizar em vez de se teletransportar.
 *
 * @param {Float32Array} positions
 * @returns {Float32Array} uma nova nuvem, ordenada
 */
function sortByMorton(positions) {
  const count = positions.length / 3;
  const keys = new Uint32Array(count);

  // As posições já estão normalizadas em torno de zero, com raio ~FIT_RADIUS.
  const span = FIT_RADIUS * 2.2;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    keys[i] = morton3(
      quantize(positions[i3], span),
      quantize(positions[i3 + 1], span),
      quantize(positions[i3 + 2], span),
    );
  }

  const order = radixSort(keys);

  // Devolve um array novo em vez de copiar de volta para `positions`: o
  // resultado embaralhado não pode ser escrito sobre a fonte enquanto ela
  // ainda está sendo lida, e a cópia extra custava 2 MB de memória à toa.
  const sorted = new Float32Array(positions.length);
  for (let i = 0; i < count; i++) {
    const from = order[i] * 3;
    const to = i * 3;
    sorted[to] = positions[from];
    sorted[to + 1] = positions[from + 1];
    sorted[to + 2] = positions[from + 2];
  }
  return sorted;
}

/** Quantos bits cada passada do radix consome. 10 bits = 1024 baldes. */
const RADIX_BITS = 10;
const RADIX_SIZE = 1 << RADIX_BITS;
const RADIX_MASK = RADIX_SIZE - 1;

/**
 * Ordena os ÍNDICES de `keys` por radix LSD, em três passadas de 10 bits.
 *
 * A chave de Morton tem exatamente 30 bits (10 por eixo), então três passadas
 * cobrem a chave inteira sem sobra. Um `Array.sort` com comparador precisaria
 * chamar uma função JS ~n·log(n) vezes — medido em 23–26 ms para 180 mil
 * pontos, um quinto do custo total de montar uma forma. O radix é linear e
 * não chama nada: são três varreduras de contagem sobre inteiros.
 *
 * Estável por construção (os baldes preservam a ordem de entrada), o que
 * mantém determinística a nuvem produzida para o mesmo modelo.
 *
 * @param {Uint32Array} keys
 * @returns {Uint32Array} índices de 0..n-1 na ordem crescente de chave
 */
function radixSort(keys) {
  const count = keys.length;
  let source = new Uint32Array(count);
  for (let i = 0; i < count; i++) source[i] = i;

  let target = new Uint32Array(count);
  const buckets = new Uint32Array(RADIX_SIZE);

  for (let shift = 0; shift < 30; shift += RADIX_BITS) {
    buckets.fill(0);
    for (let i = 0; i < count; i++) buckets[(keys[source[i]] >>> shift) & RADIX_MASK]++;

    // Contagem -> deslocamento inicial de cada balde (soma de prefixos).
    let running = 0;
    for (let bucket = 0; bucket < RADIX_SIZE; bucket++) {
      const size = buckets[bucket];
      buckets[bucket] = running;
      running += size;
    }

    for (let i = 0; i < count; i++) {
      const index = source[i];
      target[buckets[(keys[index] >>> shift) & RADIX_MASK]++] = index;
    }

    const swap = source;
    source = target;
    target = swap;
  }

  return source;
}

/** Mundo contínuo -> grade de 1024 passos por eixo (10 bits, o teto do Morton 32). */
function quantize(value, span) {
  const t = (value / span + 0.5) * 1023;
  return Math.max(0, Math.min(1023, Math.round(t)));
}

/** Intercala os bits de x, y e z. */
function morton3(x, y, z) {
  return (spreadBits(x) | (spreadBits(y) << 1) | (spreadBits(z) << 2)) >>> 0;
}

/** Espalha 10 bits deixando dois zeros entre cada um. */
function spreadBits(n) {
  n &= 0x000003ff;
  n = (n ^ (n << 16)) & 0xff0000ff;
  n = (n ^ (n << 8)) & 0x0300f00f;
  n = (n ^ (n << 4)) & 0x030c30c3;
  n = (n ^ (n << 2)) & 0x09249249;
  return n >>> 0;
}

/**
 * A nuvem de repouso: uma nebulosa. Não é uma esfera oca nem um cubo de
 * ruído — é uma casca com espessura e densidade caindo para fora, que é o
 * que dá a leitura de "volume de poeira" em vez de "bola de pontos".
 */
export function makeNebula(count, radius = 3.1) {
  const iniciado = performance.now();
  const positions = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    // Direção uniforme na esfera (o método do cosseno; sortear os três eixos
    // e normalizar concentraria pontos nos vértices do cubo de amostragem).
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);

    // Casca FINA, não volume preenchido. Um volume cheio empilha pontos em
    // profundidade e o olho lê ruído uniforme, não nuvem — o mesmo motivo
    // pelo qual as formas amostradas na superfície ficam nítidas.
    // A leve cauda para dentro evita a casca de espessura única, que lê como
    // casca de ovo.
    const r = radius * (0.86 + 0.14 * Math.pow(Math.random(), 0.6));

    const i3 = i * 3;
    positions[i3] = s * Math.cos(theta) * r;
    positions[i3 + 1] = u * r * 0.85; // levemente achatada: lê como galáxia
    positions[i3 + 2] = s * Math.sin(theta) * r;
  }

  const nuvem = sortByMorton(positions);
  // Sem malha de origem: a nebulosa é gerada, não amostrada. Zerar os
  // triângulos é a leitura honesta, e é o que o HUD mostra como "—".
  cloudStats.set(nuvem, {
    vertices: 0,
    triangulos: 0,
    particulas: count,
    ms: Math.round(performance.now() - iniciado),
  });
  return nuvem;
}
