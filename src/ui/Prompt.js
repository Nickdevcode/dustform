/**
 * O campo de texto e a linha de status.
 *
 * Isola o DOM do resto do app: o main não busca elemento nem mexe em classe,
 * só assina eventos e pede para mostrar estado.
 */
export class Prompt {
  /**
   * @param {object} refs
   * @param {HTMLFormElement} refs.form
   * @param {HTMLInputElement} refs.input
   * @param {HTMLElement} refs.status
   */
  constructor({ form, input, status, credit }) {
    this.form = form;
    this.input = input;
    this.statusEl = status;
    this.creditEl = credit;

    /** @type {{ submit: Function[], typing: Function[], settle: Function[] }} */
    this.listeners = { submit: [], typing: [], settle: [] };

    this.typingTimer = 0;

    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = this.input.value.trim();
      if (value) this.#emit('submit', value);
    });

    this.input.addEventListener('input', () => {
      this.#emit('typing');
      // Parou de digitar por um instante = parou de digitar. Sem isso a nuvem
      // ficaria presa no estado de escuta até o Enter.
      //
      // O `settle` leva junto o que está escrito: é o gancho que o
      // aquecimento usa para adiantar a busca antes do Enter, e ele precisa
      // saber o quê. Ninguém mais precisa do valor, mas mandar de graça é
      // melhor que obrigar o ouvinte a ir buscar no DOM.
      clearTimeout(this.typingTimer);
      this.typingTimer = setTimeout(
        () => this.#emit('settle', this.input.value.trim()),
        900,
      );
    });
  }

  on(event, handler) {
    this.listeners[event]?.push(handler);
    return this;
  }

  #emit(event, ...args) {
    for (const handler of this.listeners[event] ?? []) handler(...args);
  }

  /**
   * @param {string} text
   * @param {'idle'|'working'|'error'} [tone]
   */
  setStatus(text, tone = 'idle') {
    this.statusEl.textContent = text;
    this.statusEl.dataset.tone = tone;
  }

  /** Trava o campo enquanto uma forma está sendo resolvida. */
  setBusy(busy) {
    this.input.disabled = busy;
    if (!busy) this.input.focus();
  }

  focus() {
    this.input.focus();
  }

  /**
   * Mostra a atribuição do modelo, com os links clicáveis que a licença exige.
   *
   * Monta os nós via DOM em vez de innerHTML: o texto vem de uma API externa
   * e escrever HTML cru com ele seria um XSS esperando acontecer.
   */
  setCredit(text) {
    if (!this.creditEl) return;
    this.creditEl.replaceChildren();
    if (!text) return;

    // A classe final exclui '.' para o ponto que fecha a frase não entrar
    // na URL — a atribuição da Poly Pizza vem como "...ID. Licence at ...".
    for (const piece of String(text).split(/(https?:\/\/[^\s,]*[^\s,.])/g)) {
      if (!piece) continue;
      if (/^https?:\/\//.test(piece)) {
        const a = document.createElement('a');
        a.href = piece;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = piece.replace(/^https?:\/\//, '');
        this.creditEl.append(a);
      } else {
        this.creditEl.append(document.createTextNode(piece));
      }
    }
  }
}
