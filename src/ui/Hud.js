/**
 * O painel de leitura da máquina.
 *
 * Mostra o que estava acontecendo o tempo todo e ninguém via: quantas
 * partículas a placa aguentou, quanta geometria virou poeira, quantos
 * candidatos a busca trouxe e quantos sobreviveram à peneira, se a IA foi
 * acionada e por qual palavra ela entrou.
 *
 * TRÊS REGRAS que o painel não pode quebrar:
 *
 * 1. NÃO ROUBA O PONTEIRO. `pointer-events: none` na lista inteira. A tela é
 *    para orbitar e para a poeira sentir o cursor; um retângulo morto no
 *    canto estragaria as duas coisas.
 * 2. NÃO MEXE NO DOM À TOA. São ~10 campos atualizados a 60 Hz. Escrever
 *    `textContent` sem comparar antes dispara layout em toda linha, todo
 *    quadro — o painel que mede a fluidez passaria a atrapalhá-la.
 * 3. NÃO INVENTA. Campo sem dado mostra "—". Um HUD que arredonda o que não
 *    sabe é pior que HUD nenhum, porque parece que sabe.
 */

/**
 * Janela da média de quadros.
 *
 * Um segundo. Curto demais e o número tremula tanto que não dá para ler;
 * longo demais e ele deixa de acusar o engasgo que a gente quer ver — que é
 * exatamente o de trocar de forma.
 */
const FPS_WINDOW_MS = 1000;

const VAZIO = '—';

export class Hud {
  /**
   * @param {HTMLElement} root  a `<section>` do painel — é ela que o CSS
   *   estiliza e é nela que o estado de aberto/fechado mora. O `<dl>` de
   *   dentro é detalhe de montagem, e o painel o encontra sozinho.
   * @param {object} fontes
   * @param {() => number} fontes.particulas
   * @param {() => string} fontes.estado
   * @param {() => object|null} fontes.forma    o que está na tela agora
   * @param {() => object|null} fontes.busca    o trace da última resolução
   * @param {() => object} fontes.cache
   */
  constructor(root, fontes) {
    this.root = root;
    this.lista = root.querySelector('.hud__lista');
    this.corpo = root.querySelector('.hud__corpo');
    this.botao = root.querySelector('.hud__botao');
    this.fontes = fontes;

    this.botao?.addEventListener('click', () => this.toggle());

    this.campos = new Map();
    this.ultimos = new Map();

    this.quadros = 0;
    this.janela = 0;
    this.fps = 0;
    this.piorMs = 0;

    this.#montar();
    this.visivel = true;
  }

  /**
   * @param {boolean} [forcado] sem argumento, alterna
   */
  toggle(forcado) {
    this.visivel = forcado ?? !this.visivel;
    this.root.dataset.aberto = String(this.visivel);

    // `hidden` só no CORPO, nunca na seção: o botão precisa continuar
    // alcançável para trazer o painel de volta. E é `hidden` de verdade, e
    // não opacidade — dez campos que mudam a cada quadro, narrados por um
    // leitor de tela enquanto estão invisíveis, seriam hostis.
    this.corpo.hidden = !this.visivel;
    this.botao?.setAttribute('aria-expanded', String(this.visivel));
  }

  #montar() {
    const linhas = [
      ['particulas', 'partículas'],
      ['fps', 'quadros'],
      ['forma', 'forma'],
      ['acervo', 'acervo'],
      ['malha', 'malha'],
      ['busca', 'busca'],
      ['ia', 'ia'],
      ['leitura', 'leitura'],
      ['cache', 'cache'],
      ['estado', 'estado'],
    ];

    for (const [id, rotulo] of linhas) {
      const dt = document.createElement('dt');
      dt.textContent = rotulo;

      const dd = document.createElement('dd');
      dd.textContent = VAZIO;
      dd.dataset.campo = id;

      this.lista.append(dt, dd);
      this.campos.set(id, dd);
      this.ultimos.set(id, VAZIO);
    }
  }

  /** Escreve só quando o valor mudou de verdade (regra 2). */
  #set(id, valor) {
    const texto = valor === null || valor === undefined || valor === '' ? VAZIO : String(valor);
    if (this.ultimos.get(id) === texto) return;
    this.ultimos.set(id, texto);

    const campo = this.campos.get(id);
    campo.textContent = texto;
    campo.dataset.vazio = String(texto === VAZIO);
  }

  /** Chamado a cada quadro. */
  update(delta) {
    // O contador roda mesmo com o painel fechado: reabrir e ver "0 fps" por
    // um segundo seria um número errado na tela, e a regra 3 vale sempre.
    this.quadros += 1;
    this.janela += delta * 1000;
    this.piorMs = Math.max(this.piorMs, delta * 1000);

    if (this.janela >= FPS_WINDOW_MS) {
      this.fps = Math.round((this.quadros * 1000) / this.janela);
      this.pico = Math.round(this.piorMs);
      this.quadros = 0;
      this.janela = 0;
      this.piorMs = 0;
    }

    if (!this.visivel) return;

    const { fontes } = this;

    this.#set('particulas', formatarNumero(fontes.particulas()));
    this.#set('fps', this.fps ? `${this.fps}/s · pico ${this.pico} ms` : null);
    this.#set('estado', fontes.estado());

    const forma = fontes.forma();
    this.#set('forma', forma?.label);
    this.#set('acervo', forma?.source);
    this.#set(
      'malha',
      forma?.malha?.triangulos
        ? `${formatarNumero(forma.malha.triangulos)} tri · ${forma.malha.ms} ms`
        : null,
    );

    const busca = fontes.busca();
    this.#set(
      'busca',
      busca ? `${busca.crus} → ${busca.aprovados} · ${busca.msBusca}+${busca.msPeneira} ms` : null,
    );
    this.#set('ia', busca ? descreverIa(busca) : null);
    this.#set('leitura', busca?.leitura);

    const cache = fontes.cache();
    this.#set('cache', `${cache.formas} formas · ${cache.mb} MB`);
  }
}

/**
 * Uma linha honesta sobre o que a IA fez neste termo.
 *
 * Quatro estados, e cada um descreve uma decisão diferente: a peneira sempre
 * roda (é ela que separa a placa da capinha), o roteador só roda quando o
 * pré-classificador local pede, e a tradução só conta como USADA quando foi
 * ela que trouxe os candidatos.
 *
 * O último ramo existe pela regra 3 (não inventar): quando o roteador rodou e
 * o termo terminou sem forma nenhuma, dizer "não precisou" seria mentira — ele
 * precisou e não deu conta, que é o caso de "saudade" e de qualquer palavra
 * sem forma física.
 */
function descreverIa(busca) {
  if (busca.via) return `peneira + roteador → "${busca.via}"`;
  if (!busca.roteado) return 'peneira';
  return busca.aprovados > 0
    ? 'peneira + roteador (não precisou)'
    : 'peneira + roteador (sem saída)';
}

/** 180000 -> "180.000". Separador de milhar em pt-BR. */
function formatarNumero(valor) {
  return Number(valor ?? 0).toLocaleString('pt-BR');
}
