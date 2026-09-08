import {
  PerspectiveCamera,
  Scene,
  Timer,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Pointer } from './Pointer.js';

/**
 * O palco: renderer, câmera, órbita e o laço de animação.
 *
 * Não sabe nada sobre partículas — recebe objetos para desenhar e funções
 * para chamar a cada quadro. Assim o motor visual pode ser testado (ou
 * trocado) sem tocar em quem produz as formas.
 */
export class Stage {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    // Timer substitui o Clock, deprecado no three r185. Diferença que
    // importa: precisa de update() antes de ler delta/elapsed, e ele já
    // trava o salto de tempo quando a aba volta de segundo plano.
    this.timer = new Timer();
    this.timer.connect(document);

    /** @type {Array<(elapsed: number, delta: number) => void>} */
    this.updaters = [];

    this.scene = new Scene();

    this.camera = new PerspectiveCamera(50, 1, 0.1, 100);
    this.camera.position.set(0, 0.4, 7.6);

    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      // Sem alpha: o fundo é preto opaco e o compositor do navegador
      // economiza uma passada quando sabe que a tela é opaca.
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 1);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.enablePan = false; // arrastar deve orbitar, nunca deslocar
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 18;
    this.controls.rotateSpeed = 0.6;
    this.controls.zoomSpeed = 0.7;
    // Giro lento e contínuo: nada na tela fica parado.
    this.controls.autoRotate = true;
    this.autoRotateSpeed = 0.35;
    this.controls.autoRotateSpeed = 0.35;

    // Enquanto o dedo/mouse está arrastando, o giro automático atrapalha.
    //
    // Ligar e desligar no seco dava um tranco: o usuário solta o arrasto e a
    // cena parte na hora, na velocidade cheia, na direção do giro automático
    // — que raramente é a direção em que ele estava girando. Agora a
    // velocidade é perseguida (ver `update`), então o retorno é uma retomada.
    this.controls.addEventListener('start', () => {
      this.autoRotating = false;
    });
    this.controls.addEventListener('end', () => {
      this.autoRotating = true;
    });
    this.autoRotating = true;

    /** O cursor, traduzido para a régua das partículas. */
    this.pointer = new Pointer(canvas, this.camera);

    this.#bindResize();
    this.resize();
  }

  /** Registra uma função chamada a cada quadro. */
  onFrame(fn) {
    this.updaters.push(fn);
  }

  add(object3d) {
    this.scene.add(object3d);
  }

  #bindResize() {
    // ResizeObserver pega mudanças de layout que o evento `resize` da window
    // não vê (barra de endereço do mobile encolhendo, split screen, devtools).
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.canvas);
    window.addEventListener('orientationchange', () => this.resize());
  }

  resize() {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;

    // Acima de 2 o custo por pixel cresce e ninguém enxerga a diferença
    // num campo de partículas — é o melhor corte de performance disponível.
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.pixelRatio = pixelRatio;
    this.viewportHeight = height * pixelRatio;
  }

  start() {
    this.renderer.setAnimationLoop(() => {
      this.timer.update();
      const delta = Math.min(this.timer.getDelta(), 0.05);
      const elapsed = this.timer.getElapsed();

      // O cursor primeiro: quem desenha neste quadro tem que ver a posição
      // deste quadro, não a do anterior.
      this.pointer.update(delta);

      for (const update of this.updaters) update(elapsed, delta);

      // A velocidade do giro automático é perseguida, nunca chaveada — ver a
      // nota no construtor. O `controls.update()` abaixo lê este valor.
      const alvo = this.autoRotating ? this.autoRotateSpeed : 0;
      this.controls.autoRotateSpeed +=
        (alvo - this.controls.autoRotateSpeed) * (1 - Math.exp(-2.6 * delta));

      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.observer?.disconnect();
    this.timer.dispose();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
