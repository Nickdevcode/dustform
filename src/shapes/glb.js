/**
 * O download de um arquivo de modelo: teto de tempo, teto de tamanho.
 *
 * Só isto mora aqui. O parse de cada formato foi para `loadScene.js` e a
 * amostragem para `sampler.worker.js` — o que sobrou é a parte que os dois
 * caminhos, o do worker e o da thread principal, compartilham sem discutir.
 */

/** Acima disso a aba trava ao montar os buffers. */
const MAX_BYTES = 12 * 1024 * 1024;

/**
 * Teto de espera pelo arquivo.
 *
 * O servidor já tinha timeout em toda chamada externa; o cliente não tinha
 * nenhum, e é ele quem baixa os modelos. Um CDN pendurado deixava a promessa
 * viva para sempre: a forma nunca chegava, o candidato seguinte nunca era
 * tentado, e o único sintoma era a nuvem parada. É o mesmo defeito que
 * derrubou o app quando a Poly Pizza caiu, só que do lado de cá.
 *
 * Generoso de propósito: aqui não é uma busca que pode ser descartada, é o
 * arquivo que o usuário está esperando. Modelo grande em rede ruim leva
 * segundos legitimamente.
 */
const DOWNLOAD_TIMEOUT_MS = 12_000;

/**
 * Baixa um arquivo binário com teto de tempo e de tamanho.
 *
 * O tamanho é conferido pelo cabeçalho ANTES de puxar o corpo. Sem isso,
 * rejeitar um modelo de 400 MB custava baixar os 400 MB primeiro — o teto
 * protegia a memória, mas não a banda nem o tempo de quem estava esperando.
 *
 * @param {string} url
 * @param {AbortSignal} [signal]
 * @returns {Promise<ArrayBuffer>}
 */
export async function download(url, signal) {
  const response = await fetch(url, {
    signal: mergeSignals(AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), signal),
  });
  if (!response.ok) throw new Error(`download falhou: ${response.status}`);

  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_BYTES) {
    // Cancela a conexão em vez de deixá-la escorrer: o corpo continuaria
    // chegando enquanto ninguém mais quer o resultado.
    response.body?.cancel().catch(() => {});
    throw new Error(`modelo grande demais: ${(declared / 1e6).toFixed(1)} MB`);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_BYTES) {
    // Nem todo servidor manda content-length (resposta em chunks). O teto
    // depois do download continua sendo a rede de segurança.
    throw new Error(`modelo grande demais: ${(buffer.byteLength / 1e6).toFixed(1)} MB`);
  }

  return buffer;
}

/**
 * Junta o timeout com o cancelamento de quem chamou.
 *
 * `AbortSignal.any` existe em todo navegador que roda WebGL2, mas o fallback
 * é barato e evita uma exceção obscura num ambiente inesperado.
 */
function mergeSignals(timeout, external) {
  if (!external) return timeout;
  return AbortSignal.any ? AbortSignal.any([timeout, external]) : timeout;
}
