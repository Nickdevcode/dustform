import { loadScene } from './loadScene.js';
import { cloudStats, sampleSurface } from './sampling.js';

/**
 * A porta de entrada para "esta URL vira uma nuvem de pontos".
 *
 * Manda o trabalho para `sampler.worker.js` e, se por qualquer motivo o
 * worker não existir ou quebrar, faz o mesmo trabalho aqui mesmo. O
 * resultado é idêntico nos dois caminhos — o que muda é se a thread que
 * desenha para de desenhar durante o cálculo.
 *
 * A DEGRADAÇÃO É SILENCIOSA DE PROPÓSITO, e é o mesmo princípio que governa
 * o roteador e a peneira: worker indisponível não é modo de erro, é o app de
 * antes. Não há navegador que rode WebGL2 e não tenha módulos em worker, mas
 * há extensão, CSP corporativa e política de sandbox que os bloqueiam, e
 * nenhuma dessas pode custar a forma que a pessoa pediu.
 */

/** Quantas amostragens podem correr ao mesmo tempo. */
const WORKERS = 2;

/**
 * Teto de espera pelo worker.
 *
 * Não é o teto do download — esse já existe dentro do `download`, e é maior.
 * Este cobre o caso que nenhum outro cobre: o worker que trava sem responder
 * e sem falhar. Sem ele, a promessa ficaria viva para sempre e a forma nunca
 * chegaria, que é exatamente o defeito de rede que este projeto já consertou
 * duas vezes — em outro lugar.
 */
const WORKER_TIMEOUT_MS = 20_000;

let pool = null;
let proximo = 0;
let sequencia = 0;

/** Promessas em voo, por id de pedido. */
const pendentes = new Map();

/**
 * @param {object} pedido
 * @param {string} pedido.url
 * @param {'glb'|'stl'|'gltf'} [pedido.formato]
 * @param {Record<string, string>} [pedido.include] só a Poly Haven usa
 * @param {number} count
 * @returns {Promise<Float32Array>}
 */
export function samplePointsFromUrl(pedido, count) {
  const workers = obterPool();
  if (!workers) return naThreadPrincipal(pedido, count);

  // Rodízio simples. Uma fila com atribuição ao worker ocioso seria melhor no
  // papel, mas aqui os pedidos são poucos e longos: o rodízio já os espalha,
  // e a contabilidade extra custaria mais linhas do que economiza tempo.
  const worker = workers[proximo++ % workers.length];
  const id = ++sequencia;

  return new Promise((resolve, reject) => {
    const relogio = setTimeout(() => {
      pendentes.delete(id);
      reject(new Error('a amostragem não respondeu a tempo'));
    }, WORKER_TIMEOUT_MS);

    pendentes.set(id, { resolve, reject, relogio });
    worker.postMessage({ id, count, ...pedido });
  }).catch((erro) => {
    // Falhou no worker: tenta na thread principal antes de desistir. É lento,
    // mas "lento" e "não achei" não são a mesma coisa para quem está olhando.
    console.warn('[dustform] amostragem em worker falhou, refazendo aqui:', erro);
    return naThreadPrincipal(pedido, count);
  });
}

/**
 * Cria o conjunto de workers na primeira chamada.
 *
 * `null` para sempre se a criação falhar: insistir a cada modelo custaria uma
 * exceção por forma e não mudaria o resultado.
 */
function obterPool() {
  if (pool !== null) return pool || null;

  try {
    pool = Array.from({ length: WORKERS }, () => {
      // `new URL(..., import.meta.url)` é o que o Vite reconhece para
      // empacotar o worker como um módulo próprio. String literal não
      // funciona em produção: o caminho muda com o hash do build.
      const worker = new Worker(new URL('./sampler.worker.js', import.meta.url), {
        type: 'module',
      });
      worker.addEventListener('message', aoResponder);
      worker.addEventListener('error', (evento) => {
        console.warn('[dustform] worker de amostragem quebrou:', evento.message);
      });
      return worker;
    });
    return pool;
  } catch (erro) {
    console.info('[dustform] sem worker de amostragem, seguindo na thread principal:', erro);
    pool = false;
    return null;
  }
}

function aoResponder(evento) {
  const { id, points, stats, error } = evento.data;
  const pedido = pendentes.get(id);
  if (!pedido) return; // já venceu pelo relógio

  pendentes.delete(id);
  clearTimeout(pedido.relogio);

  if (error) {
    pedido.reject(new Error(error));
    return;
  }

  // O `WeakMap` do worker não atravessa: a nuvem chega como um buffer novo,
  // e é aqui que ela reencontra suas estatísticas.
  if (stats) cloudStats.set(points, stats);
  pedido.resolve(points);
}

/**
 * O mesmo trabalho, aqui mesmo — a rede de segurança.
 *
 * Chama `loadScene` e `sampleSurface`, exatamente como o worker. É por isso
 * que o plano B produz o MESMO resultado e não um parecido: o código é o
 * mesmo, só muda a thread em que ele roda.
 */
async function naThreadPrincipal(pedido, count) {
  const raiz = await loadScene(pedido);
  return sampleSurface(raiz, count);
}
