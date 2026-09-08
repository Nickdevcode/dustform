/**
 * Medição de uso.
 *
 * Existe para responder UMA pergunta com número em vez de palpite: das coisas
 * que você realmente digita, quanto o catálogo atual cobre? Esse número é o
 * que decide se o próximo degrau da cascata vale ser um acervo maior
 * (trabalho, grátis) ou geração sob demanda (fácil, pago).
 *
 * Fica no localStorage porque a pergunta é sobre o SEU uso, não sobre tráfego
 * agregado — não há servidor de analytics nem precisa haver.
 */

const STORAGE_KEY = 'dustform:usage:v1';
const MAX_ENTRIES = 500;

function read() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    // localStorage pode estar bloqueado (aba anônima, cookies off). Medir é
    // secundário: nunca pode derrubar o app.
    return [];
  }
}

function write(entries) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    /* sem espaço ou sem permissão — segue o jogo */
  }
}

/**
 * @param {string} q  termo pedido, já normalizado
 * @param {{ ok: boolean, source: string|null, ms: number }} result
 */
export function record(q, { ok, source, ms }) {
  const entries = read();
  entries.push({ q, ok, source, ms: Math.round(ms), at: Date.now() });
  write(entries);
}

/** Resumo legível — a resposta à pergunta que motivou este módulo. */
export function stats() {
  const entries = read();
  if (entries.length === 0) return 'Nenhuma consulta registrada ainda.';

  const total = entries.length;
  const hits = entries.filter((e) => e.ok);

  const bySource = {};
  for (const e of hits) bySource[e.source ?? '?'] = (bySource[e.source ?? '?'] ?? 0) + 1;

  // Os termos únicos que falharam são a lista de compras do próximo degrau:
  // é literalmente o que o catálogo atual não cobre.
  const missed = [...new Set(entries.filter((e) => !e.ok).map((e) => e.q))];

  const latencies = hits.map((e) => e.ms).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0;

  return {
    consultas: total,
    termosUnicos: new Set(entries.map((e) => e.q)).size,
    taxaDeAcerto: `${((hits.length / total) * 100).toFixed(1)}%`,
    porProvider: bySource,
    latenciaMediana: `${median}ms`,
    naoEncontrados: missed,
  };
}

/** Para colar num relatório ou levar para outra máquina. */
export function exportJson() {
  return JSON.stringify(read(), null, 2);
}

export function reset() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nada a fazer */
  }
  return 'Histórico de uso apagado.';
}
