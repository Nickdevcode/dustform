import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three';
import { fragmentShader, vertexShader } from './dust.glsl.js';

/**
 * A nuvem. Dona dos buffers e do material; não decide QUANDO nada acontece —
 * isso é do Director. A interface pública é pequena de propósito:
 * `morphTo(points)` e os setters de estado.
 */
export class DustField {
  /**
   * @param {object} options
   * @param {number} options.count      quantas partículas
   * @param {number} options.pointSize  tamanho base, em px de referência
   * @param {boolean} options.reducedMotion
   */
  constructor({ count = 150_000, pointSize = 14, reducedMotion = false } = {}) {
    this.count = count;
    this.reducedMotion = reducedMotion;

    const positions = new Float32Array(count * 3); // alvo atual
    const origins = new Float32Array(count * 3);   // de onde saiu
    const seeds = new Float32Array(count * 3);
    const staggers = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      seeds[i * 3 + 0] = Math.random();
      seeds[i * 3 + 1] = Math.random();
      seeds[i * 3 + 2] = Math.random();
    }

    // As origens NÃO podem começar zeradas. Com todas as partículas em
    // (0,0,0), a primeira formação as dispara do mesmo pixel e o blending
    // aditivo satura num borrão branco no centro da tela. Espalhá-las numa
    // casca larga troca esse defeito pela entrada que a gente queria de
    // qualquer forma: poeira convergindo de fora.
    seedDistantShell(origins, count, 9);

    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3));
    this.geometry.setAttribute('aOrigin', new BufferAttribute(origins, 3));
    this.geometry.setAttribute('aSeed', new BufferAttribute(seeds, 3));
    this.geometry.setAttribute('aStagger', new BufferAttribute(staggers, 1));

    // A nuvem muda de forma o tempo todo; um bounding sphere fixo e generoso
    // evita recalcular a cada morph e impede o frustum culling de sumir com
    // tudo durante a dissolução, quando as partículas saem do volume.
    this.geometry.boundingSphere = null;
    this.geometry.computeBoundingSphere = () => {};
    this.geometry.boundingSphere = { center: { x: 0, y: 0, z: 0 }, radius: 30 };

    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      // Aditivo: onde a poeira se acumula, ela acende sozinha. É o glow do
      // efeito sem nenhum passe de pós-processamento.
      blending: AdditiveBlending,
      depthWrite: false, // sem isso as partículas recortam umas às outras
      depthTest: true,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 1 },
        uPointSize: { value: pointSize },
        uPixelRatio: { value: 1 },
        uViewportHeight: { value: 900 },
        uIdle: { value: 1 },
        uDissolve: { value: 0 },
        uSettle: { value: 0 },
        uMotionScale: { value: reducedMotion ? 0.25 : 1 },
        // Blending aditivo soma: com 100 mil+ partículas cada uma tem que
        // contribuir pouco, ou a nuvem satura em branco chapado.
        uOpacity: { value: 0.5 },
        uCamDistance: { value: 7.6 },
        uDustColor: { value: new Color('#dceaf5') },
        uAccentColor: { value: new Color('#4dd0ff') },
        // O cursor, em espaço de câmera. Ver a nota no shader sobre por que
        // não é em espaço de mundo.
        uPointer: { value: new Vector3(0, 0, -1000) },
        uPointerUp: { value: new Vector3(0, 1, 0) },
        uPointerForce: { value: 0 },
        // Em unidades de mundo, e a forma inteira tem raio 1,9 (FIT_RADIUS).
        // Com 1,15 a influência cobria mais da metade do objeto; 0,45 é da
        // ordem de um dedo passando por cima.
        uPointerRadius: { value: 0.45 },
        // O DESLOCAMENTO é de propósito quase nada — ver a nota longa no
        // shader. Deslocar sustentado deforma a silhueta, e a silhueta é o
        // conteúdo; quem carrega o efeito aqui é o brilho.
        uPointerPush: { value: 0.028 },
        uPointerLift: { value: 0.065 },
      },
    });

    this.points = new Points(this.geometry, this.material);
    this.points.frustumCulled = false;

    this.progress = 1;
    this.morphDuration = 2.4;
    this.isMorphing = false;

    /**
     * O pulso de chegada. Vai a 1 no instante em que a forma se completa e
     * decai sozinho; o shader o usa para a onda que percorre o objeto.
     * Mora aqui, e não no Director, porque quem sabe que a viagem acabou é o
     * campo — o Director só descobre isso perguntando.
     */
    this.settle = 0;
  }

  get object3d() {
    return this.points;
  }

  /**
   * Troca a forma alvo. As posições atuais viram as novas origens, então a
   * transição parte de onde a nuvem realmente está — inclusive se um morph
   * anterior ainda estava a meio caminho.
   *
   * @param {Float32Array} targets  count*3 posições
   */
  morphTo(targets) {
    if (targets.length !== this.count * 3) {
      throw new Error(
        `DustField.morphTo esperava ${this.count * 3} floats, recebeu ${targets.length}`,
      );
    }

    const position = this.geometry.getAttribute('position');
    const origin = this.geometry.getAttribute('aOrigin');
    const stagger = this.geometry.getAttribute('aStagger');

    this.#freezeIntoOrigins(position.array, origin.array);

    position.array.set(targets);
    position.needsUpdate = true;
    origin.needsUpdate = true;

    this.#buildStagger(targets, stagger.array);
    stagger.needsUpdate = true;

    this.progress = 0;
    this.isMorphing = true;
    this.settle = 0;
    this.material.uniforms.uProgress.value = 0;
    this.material.uniforms.uSettle.value = 0;
  }

  /**
   * Congela a posição visível de cada partícula nas origens do próximo morph.
   *
   * Reproduz a interpolação do vertex shader — MESMA curva, MESMO
   * escalonamento e a mesma força de mola por partícula, lida da mesma
   * semente. Essa última parte não é preciosismo: desde que o overshoot
   * passou a variar por partícula, usar a constante antiga aqui daria um
   * salto visível ao trocar de forma no meio de uma viagem, e o salto seria
   * proporcional a quão longe a partícula estivesse do valor médio.
   *
   * Ignora de propósito o arco, a torção, a respiração e o cursor: são
   * deslocamentos pequenos, e replicá-los na CPU custaria caro para corrigir
   * um erro que some no quadro seguinte, quando a nova viagem já começou.
   */
  #freezeIntoOrigins(positions, origins) {
    if (!this.isMorphing) {
      // Nuvem assentada: a posição visível é o próprio alvo.
      origins.set(positions);
      return;
    }

    const stagger = this.geometry.getAttribute('aStagger').array;
    const seeds = this.geometry.getAttribute('aSeed').array;
    const SPREAD = 0.45;
    const p = this.progress;

    for (let i = 0; i < this.count; i++) {
      const t = Math.min(Math.max((p - stagger[i] * SPREAD) / (1 - SPREAD), 0), 1);
      const e = easeOutBack(t, springForce(seeds[i * 3 + 1]));
      const i3 = i * 3;
      origins[i3] += (positions[i3] - origins[i3]) * e;
      origins[i3 + 1] += (positions[i3 + 1] - origins[i3 + 1]) * e;
      origins[i3 + 2] += (positions[i3 + 2] - origins[i3 + 2]) * e;
    }
  }

  /**
   * Define a ordem de chegada. Base: altura — o objeto se ergue de baixo para
   * cima. Uma pitada de aleatório quebra a régua perfeita, que a olho nu lê
   * como cortina descendo em vez de matéria se juntando.
   */
  #buildStagger(targets, out) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < this.count; i++) {
      const y = targets[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = maxY - minY || 1;

    for (let i = 0; i < this.count; i++) {
      const height = (targets[i * 3 + 1] - minY) / span;
      out[i] = Math.min(height * 0.7 + Math.random() * 0.3, 1);
    }
  }

  /** Chamado a cada quadro pelo Stage. */
  update(elapsed, delta) {
    const u = this.material.uniforms;
    u.uTime.value = elapsed;

    if (this.isMorphing) {
      this.progress = Math.min(this.progress + delta / this.morphDuration, 1);
      u.uProgress.value = this.progress;
      if (this.progress >= 1) {
        this.isMorphing = false;
        // Chegou. Dispara o pulso de assentamento, que decai sozinho abaixo.
        this.settle = 1;
      }
    }

    if (this.settle > 0) {
      // ~0,6 s de vida. Decaimento exponencial e não linear porque o impacto
      // tem que ser forte no primeiro quadro e sumir sem ser notado saindo.
      this.settle = Math.max(this.settle - delta * 1.7, 0);
      u.uSettle.value = this.settle * this.settle;
    }
  }

  setViewport(pixelRatio, viewportHeight) {
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    this.material.uniforms.uViewportHeight.value = viewportHeight;
  }

  /** 0 = forma definida e quieta, 1 = nuvem livre vagando. */
  setIdle(value) {
    this.material.uniforms.uIdle.value = value;
  }

  /** 0 = coesa, 1 = desmanchada. */
  setDissolve(value) {
    this.material.uniforms.uDissolve.value = value;
  }

  setOpacity(value) {
    this.material.uniforms.uOpacity.value = value;
  }

  /** Mantém o gradiente de profundidade correto enquanto o usuário dá zoom. */
  setCameraDistance(distance) {
    this.material.uniforms.uCamDistance.value = distance;
  }

  /**
   * Onde está o cursor, e o quanto ele manda.
   *
   * @param {Vector3} pointerInView  o cursor convertido para espaço de câmera
   * @param {Vector3} upInView       o eixo Y do mundo, visto pela câmera
   * @param {number} force           0 = cursor fora da tela, 1 = presente
   */
  setPointer(pointerInView, upInView, force) {
    const u = this.material.uniforms;
    u.uPointer.value.copy(pointerInView);
    u.uPointerUp.value.copy(upInView);
    u.uPointerForce.value = force;
  }

  /**
   * Calibra a resposta ao cursor, em tempo real.
   *
   * Existe porque isto é decisão de GOSTO, e gosto não se acerta lendo
   * código: se acerta mexendo e olhando. Exposto em `dustform.cursor()` para
   * que ajustar não custe uma edição, um build e um recarregamento — três
   * passos que fazem qualquer um desistir na segunda tentativa.
   *
   * @param {object} ajustes
   * @param {number} [ajustes.push]   afastamento no plano da tela
   * @param {number} [ajustes.lift]   levantamento na vertical do mundo
   * @param {number} [ajustes.raio]   alcance, em unidades de mundo
   */
  setPointerFeel({ push, lift, raio } = {}) {
    const u = this.material.uniforms;
    if (Number.isFinite(push)) u.uPointerPush.value = push;
    if (Number.isFinite(lift)) u.uPointerLift.value = lift;
    if (Number.isFinite(raio)) u.uPointerRadius.value = raio;

    return {
      push: u.uPointerPush.value,
      lift: u.uPointerLift.value,
      raio: u.uPointerRadius.value,
    };
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * A força da mola desta partícula, a partir da semente.
 *
 * Tem que ser bit a bit o que o vertex shader calcula — as duas contas
 * descrevem a mesma partícula, e discordar aqui é dar um salto na tela. Ver
 * `springForce` em `dust.glsl.js`.
 */
function springForce(seedY) {
  const fract = (x) => x - Math.floor(x);
  return 1.1 + (2.3 - 1.1) * fract(seedY * 31.7);
}

/** Mesma curva do shader — precisam concordar, ou o freeze dá salto. */
function easeOutBack(x, c1) {
  const c3 = c1 + 1;
  const f = x - 1;
  return 1 + c3 * f * f * f + c1 * f * f;
}

/**
 * Preenche um buffer com pontos numa casca esférica larga.
 *
 * Usado só para as origens iniciais: é de onde a poeira "chega" quando a
 * página abre. Não passa pelo Morton de propósito — na estreia não existe
 * forma anterior com que se alinhar, e o embaralhado deixa a convergência
 * mais orgânica.
 */
function seedDistantShell(out, count, radius) {
  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const r = radius * (0.7 + Math.random() * 0.6);

    const i3 = i * 3;
    out[i3] = s * Math.cos(theta) * r;
    out[i3 + 1] = u * r;
    out[i3 + 2] = s * Math.sin(theta) * r;
  }
}
