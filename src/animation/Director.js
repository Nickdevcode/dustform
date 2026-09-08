/**
 * O roteiro. Decide em que estado a nuvem está e conduz as transições entre
 * eles; não desenha nada e não sabe de onde vêm as formas.
 *
 * O ciclo é o produto: repouso -> escuta -> busca -> formação -> formado, com
 * dissolução no meio quando a forma troca. Cada estado tem um jeito próprio
 * de se mexer, e é a diferença entre eles que faz a coisa parecer viva em vez
 * de "um modelo 3D com um input em cima".
 */

/** @enum {string} */
export const State = {
  IDLE: 'idle',
  LISTENING: 'listening',
  SEARCHING: 'searching',
  DISSOLVING: 'dissolving',
  FORMING: 'forming',
  FORMED: 'formed',
};

/** Alvo de `uIdle` por estado: quanto a nuvem vagueia livre. */
const IDLE_LEVEL = {
  [State.IDLE]: 1.0,
  [State.LISTENING]: 0.72, // encolhe e se acalma: a nuvem "prestou atenção"
  [State.SEARCHING]: 0.55,
  [State.DISSOLVING]: 0.9,
  [State.FORMING]: 0.12,
  [State.FORMED]: 0.06, // nunca zero — matéria parada demais parece imagem
};

export class Director {
  /**
   * @param {import('../core/DustField.js').DustField} field
   * @param {{ onStateChange?: (state: string) => void }} [hooks]
   */
  constructor(field, hooks = {}) {
    this.field = field;
    this.hooks = hooks;
    this.state = State.IDLE;

    this.idle = 1;
    this.dissolve = 0;
    this.dissolveTarget = 0;
  }

  /** @param {string} next */
  to(next) {
    if (this.state === next) return;
    this.state = next;
    this.dissolveTarget = next === State.DISSOLVING ? 1 : 0;
    this.hooks.onStateChange?.(next);
  }

  /**
   * Troca a forma com dissolução no meio.
   *
   * A pausa entre desmanchar e reformar não é enfeite: sem ela a nuvem
   * interpola direto de uma silhueta para a outra e o olho lê "deformação".
   * Passando pelo caos, lê "virou outra coisa".
   *
   * @param {Float32Array} points
   */
  async formInto(points) {
    this.to(State.DISSOLVING);
    await wait(320);

    this.field.morphTo(points);
    this.to(State.FORMING);

    // Volta ao repouso do "formado" quando a viagem termina, não por relógio:
    // o próprio campo sabe quando chegou.
    await waitUntil(() => !this.field.isMorphing, 8000);
    this.to(State.FORMED);
  }

  /** Chamado a cada quadro. Persegue os alvos em vez de saltar para eles. */
  update(elapsed, delta) {
    const idleTarget = IDLE_LEVEL[this.state] ?? 1;

    // Suavização exponencial independente de framerate: em 30fps ou 144fps a
    // transição leva o mesmo tempo de relógio.
    this.idle = approach(this.idle, idleTarget, 3.2, delta);
    this.dissolve = approach(this.dissolve, this.dissolveTarget, 7.0, delta);

    this.field.setIdle(this.idle);
    this.field.setDissolve(this.dissolve);
    this.field.update(elapsed, delta);
  }
}

/** Interpolação exponencial estável a qualquer delta. */
function approach(current, target, rate, delta) {
  return current + (target - current) * (1 - Math.exp(-rate * delta));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolve quando `predicate` virar verdadeiro, com teto de segurança. */
function waitUntil(predicate, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (predicate() || performance.now() - started > timeoutMs) resolve();
      else requestAnimationFrame(tick);
    };
    tick();
  });
}
