import { Vector2, Vector3 } from 'three';

/**
 * Onde o cursor está, traduzido para a régua em que as partículas vivem.
 *
 * O mouse é um par de pixels; a poeira é um campo 3D. Este módulo faz a
 * ponte, e a decisão que ele carrega é POR QUAL RÉGUA comparar os dois.
 *
 * A tentação é converter o cursor para espaço de MUNDO — lançar um raio,
 * cruzar com um plano, ter uma coordenada bonita. Fica errado: o mundo gira
 * junto com a órbita, e a bolha de influência gira com ele. Se você mexe o
 * cursor no canto da tela e depois arrasta para girar a cena, a poeira
 * continua reagindo a um cursor que não está mais ali.
 *
 * A régua certa é o ESPAÇO DE CÂMERA. O cursor é um ponto na tela, a tela é o
 * plano da câmera, e comparar ali é comparar do jeito que o olho compara. A
 * conversão nem precisa de raycaster: com o fov e a proporção da tela, um
 * ponto em NDC vira coordenada de câmera com duas multiplicações.
 *
 * A PROFUNDIDADE ESCOLHIDA é a distância da câmera ao centro da cena. O
 * cursor não tem profundidade — ele é uma reta entrando na tela — e é o
 * shader que resolve isso, comprimindo o eixo Z ao medir distância. Aqui
 * basta pousar o ponto na fatia onde a nuvem de fato está.
 */
export class Pointer {
  /**
   * @param {HTMLElement} element  quem escuta os eventos (o canvas)
   * @param {import('three').PerspectiveCamera} camera
   */
  constructor(element, camera) {
    this.element = element;
    this.camera = camera;

    /** O cursor em NDC (-1..1 nos dois eixos). */
    this.ndc = new Vector2(0, 0);
    /** O mesmo ponto em espaço de câmera, que é o que o shader consome. */
    this.inView = new Vector3(0, 0, -1000);
    /** O "para cima" do mundo visto pela câmera — o eixo da subidinha. */
    this.upInView = new Vector3(0, 1, 0);

    /**
     * Presença, não posição.
     *
     * Vai a 1 quando o cursor entra e volta a 0 quando ele sai, sempre
     * perseguindo o alvo em vez de saltar. Sem essa suavização, tirar o mouse
     * da janela faria centenas de milhares de partículas voltarem ao lugar no
     * mesmo quadro — um estalo que denuncia que aquilo é um efeito.
     */
    this.force = 0;
    this.target = 0;

    this.#bind();
  }

  #bind() {
    // `pointer*` cobre mouse, caneta e dedo com um só caminho de código. No
    // toque a poeira reage enquanto o dedo está na tela, que é o análogo
    // honesto de "passar o mouse por cima".
    const mover = (event) => {
      const rect = this.element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      this.ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -(((event.clientY - rect.top) / rect.height) * 2 - 1),
      );
      this.target = 1;
    };

    this.element.addEventListener('pointermove', mover, { passive: true });
    this.element.addEventListener('pointerdown', mover, { passive: true });
    this.element.addEventListener('pointerleave', () => { this.target = 0; });
    this.element.addEventListener('pointercancel', () => { this.target = 0; });
    // Dedo que sai da tela não dispara `pointerleave` em todo navegador.
    this.element.addEventListener('pointerup', (event) => {
      if (event.pointerType !== 'mouse') this.target = 0;
    });
    // A aba perdeu o foco: o cursor pode ter ido para qualquer lugar, e a
    // última posição conhecida deixa de significar alguma coisa.
    window.addEventListener('blur', () => { this.target = 0; });
  }

  /**
   * Recalcula a posição em espaço de câmera. Chamado a cada quadro, porque a
   * conversão depende da câmera — que o usuário está orbitando o tempo todo.
   *
   * @param {number} delta segundos desde o quadro anterior
   */
  update(delta) {
    // Suavização exponencial: mesma resposta em 30 e em 144 quadros por
    // segundo. A entrada é mais rápida que a saída de propósito — sentir o
    // cursor chegar tem que ser imediato, vê-lo sair pode ser um desvanecer.
    const taxa = this.target > this.force ? 9 : 4;
    this.force += (this.target - this.force) * (1 - Math.exp(-taxa * delta));

    // Abaixo disso o efeito não é mais visível e a conta vira desperdício —
    // o shader tem um `if (uPointerForce > 0.0)` esperando por este zero.
    if (this.force < 0.002) {
      this.force = 0;
      this.inView.set(0, 0, -1000);
      return;
    }

    const distancia = this.camera.position.length() || 1;
    const meioFov = (this.camera.fov * Math.PI) / 360;
    const alturaMeia = Math.tan(meioFov) * distancia;

    this.inView.set(
      this.ndc.x * alturaMeia * this.camera.aspect,
      this.ndc.y * alturaMeia,
      // Negativo: em espaço de câmera, o que está à frente tem Z negativo.
      -distancia,
    );

    // O eixo Y do mundo, girado para o espaço da câmera. É o que faz a poeira
    // SUBIR em vez de escorregar para o lado quando a cena está inclinada.
    this.upInView
      .set(0, 1, 0)
      .transformDirection(this.camera.matrixWorldInverse);
  }
}
