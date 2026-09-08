/**
 * Baixa, decodifica e amostra um modelo — fora da thread que desenha.
 *
 * POR QUE ISTO EXISTE. Medido em 08/09/2026, com o HUD: um modelo de 32 mil
 * triângulos leva ~60 ms para virar nuvem, e a decodificação do glTF vem
 * antes disso e custa outro tanto. Tudo isso acontecia na MESMA thread que
 * roda o laço de animação, e sempre no pior instante possível: no meio da
 * dissolução, que é justamente quando o olho está acompanhando o movimento.
 * Dez quadros perdidos num intervalo de 320 ms é o tipo de engasgo que não
 * aparece em nenhuma média de FPS e que qualquer pessoa enxerga.
 *
 * O download também mora aqui. Não porque custe CPU — não custa — mas porque
 * assim o pedaço inteiro "endereço entra, nuvem sai" vive de um lado só, e a
 * thread principal não é acordada para juntar chunks de vários megabytes.
 *
 * O QUE ATRAVESSA A FRONTEIRA. Só o `Float32Array` da nuvem, e ele vai como
 * TRANSFERÍVEL — o buffer muda de dono em vez de ser copiado. Sem isso, os
 * 2,2 MB de uma nuvem de 180 mil pontos seriam copiados na volta e boa parte
 * do que se economizou voltaria pelo ralo.
 *
 * Este arquivo NÃO é o único caminho: `sampleWorker.js` refaz o trabalho na
 * thread principal se o worker não puder ser criado ou falhar. Os dois lados
 * chamam `loadScene` e `sampleSurface`, que é o que garante que o resultado
 * seja o mesmo e não só parecido.
 */

import { loadScene } from './loadScene.js';
import { cloudStats, sampleSurface } from './sampling.js';

self.addEventListener('message', async (event) => {
  const { id, url, count, formato, include } = event.data;

  try {
    const raiz = await loadScene({ url, formato, include });
    const points = sampleSurface(raiz, count);

    // As estatísticas ficaram do lado de cá quando `sampleSurface` rodou; o
    // HUD vive do outro. Vão junto na mensagem em vez de num segundo canal.
    self.postMessage({ id, points, stats: cloudStats.get(points) ?? null }, [points.buffer]);
  } catch (error) {
    // `Error` não é estruturado-clonável em todo navegador; a mensagem é.
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
});
