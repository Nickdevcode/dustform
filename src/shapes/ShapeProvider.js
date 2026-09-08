/**
 * Contrato entre "o que o usuário escreveu" e "onde as partículas vão parar".
 *
 * O ponto central do desenho é a separação entre BUSCAR e CARREGAR:
 *
 *   search(query) -> candidatos    barato, cacheável, muitos resultados
 *   load(candidate) -> pontos      caro (baixa e amostra), um resultado
 *
 * É isso que permite variedade sem custo. A busca de "dog" acontece UMA vez e
 * fica em cache; a escolha entre os 20 cachorros que ela achou é sorteada a
 * cada pedido, de graça. Se o desenho fosse "termo -> uma forma", repetir o
 * termo traria sempre o mesmo objeto, ou custaria uma consulta nova a cada vez.
 *
 * Em cima disso mora o AQUECIMENTO (`warm`). Medido em 07/09/2026: a busca nos
 * seis acervos leva 1,3–1,7 s e o download do modelo, 0,4–1,7 s, contra ~115 ms
 * de CPU. Quase todo o tempo de espera é rede parada — e rede parada pode
 * acontecer ANTES do Enter, enquanto o usuário ainda está digitando.
 */

import { needsRouting } from './needsRouting.js';
import { preRank } from './prerank.js';

/**
 * @typedef {object} Candidate
 * @property {string} key     identidade estável, usada como chave de cache
 * @property {string} source  qual provider produziu
 * @property {string} label   nome legível do modelo
 * @property {string} [credit] atribuição exigida pela licença
 * @property {object} payload  dados internos do provider para carregar
 */

/**
 * @typedef {object} Provider
 * @property {string} name
 * @property {boolean} [costly]  true = só é consultado se os grátis falharem
 * @property {(query: string) => Promise<Candidate[]>} search
 * @property {(candidate: Candidate, count: number) => Promise<Float32Array>} load
 */

/** Quantos modelos tentar antes de desistir de um termo. */
const MAX_LOAD_ATTEMPTS = 3;

/**
 * Quanto esperar por cada acervo na busca.
 *
 * Curto de propósito: é melhor sortear entre cinco acervos rápidos do que
 * fazer o usuário esperar pelo sexto. Um acervo fora do ar deixa de existir
 * para a busca em vez de atrasá-la.
 */
const SEARCH_TIMEOUT_MS = 3500;

/**
 * Quanto esperar por um download antes de começar o próximo EM PARALELO.
 *
 * Não é um timeout: o primeiro continua valendo, e quem chegar antes ganha.
 * A cauda de latência dos CDNs é longa e imprevisível (o HuggingFace levou
 * 1,7 s para 578 KB numa medição e 300 ms em outra), então esperar em série
 * pelo azarado custa o tempo dele inteiro. Perdido, o download continua até o
 * fim e vai para o cache — na próxima vez que o sorteio cair nele, é de graça.
 */
const HEDGE_DELAY_MS = 1200;

/** Sinal interno da corrida: "já esperei demais, começa o próximo". */
const HEDGE = Symbol('hedge');

/**
 * Teto de memória das nuvens já amostradas.
 *
 * Cada forma são `count * 3` floats — 2,2 MB com 180 mil partículas. Sem teto,
 * uma sessão longa acumula centenas de megabytes de formas que ninguém vai
 * pedir de novo.
 */
const MAX_CACHED_BYTES = 48 * 1024 * 1024;

/** Quantas falhas seguidas derrubam um acervo, e por quanto tempo. */
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60_000;

/**
 * Corte antecipado da busca: a partir de quando parar de esperar os atrasados.
 *
 * `SEARCH_TIMEOUT_MS` é o teto de quem falha; isto é o teto de quem já
 * ganhou. Seis acervos respondem entre 200 ms e 3,5 s, e o pior deles definia
 * o tempo da busca inteira mesmo quando os cinco primeiros já tinham trazido
 * material de sobra. Passado `EARLY_CUT_MS`, se já houver candidatos
 * suficientes vindos de acervos diferentes, seguimos sem o retardatário — a
 * resposta dele ainda chega e ainda é aproveitada na próxima busca do termo,
 * porque a promessa não é cancelada, só deixa de ser esperada.
 *
 * Dois acervos e não um: com um só, o sorteio de variedade perde a metade que
 * o torna variado, e a peneira perde a comparação que a torna severa.
 */
const EARLY_CUT_MS = 1100;
const EARLY_CUT_MIN_CANDIDATES = 10;
const EARLY_CUT_MIN_SOURCES = 2;

/**
 * Quão forte o sorteio favorece o topo do ranking da peneira.
 *
 * A peneira devolve os aprovados DO MELHOR PARA O PIOR, e o sorteio antigo
 * jogava essa ordem fora: escolhia uniformemente e o oitavo lugar tinha a
 * mesma chance do primeiro. Um peso geométrico conserta isso sem matar a
 * variedade — com 0,62, o primeiro leva ~38% e o último ainda tem vez, que é
 * exatamente o que "sempre variado, mas geralmente certo" quer dizer.
 */
const RANK_DECAY = 0.62;

/**
 * Quanto a busca espera pela leitura do roteador depois de já ter terminado.
 *
 * Não é o teto do roteador — esse é de 8 s e vive no servidor. É o teto da
 * PACIÊNCIA: passado isto, a peneira julga sem a dica, que é uma peneira um
 * pouco pior e muito mais rápida. O número é generoso o bastante para cobrir
 * a chamada normal (~0,7 s medidos) e curto o bastante para nunca ser sentido.
 */
const ROUTE_GRACE_MS = 900;

/** O que o roteador devolve quando não foi chamado, falhou, ou não opinou. */
const ROTA_VAZIA = Object.freeze({ keywords: [], leitura: '' });

export class ShapeResolver {
  /**
   * @param {Provider[]} providers
   * @param {object} [options]
   * @param {(query: string) => Promise<{keywords: string[], leitura: string}>} [options.translate]
   *   Roteador opcional: recebe o texto cru e devolve chaves de catálogo
   *   alternativas mais a leitura do pedido. Injetado em vez de importado para
   *   que o resolver continue funcionando — e testável — sem nenhuma IA atrás.
   * @param {(query: string, candidates: Candidate[], hint?: string) => Promise<Candidate[]>} [options.refine]
   *   Selecionador opcional: recebe os candidatos que a busca achou e devolve
   *   os que realmente são o objeto pedido. Contrato: NUNCA pode piorar — em
   *   qualquer dúvida, devolve a lista como veio.
   * @param {{knows: (k: string) => boolean, remember: (k: string) => void, forget: (k: string) => void}} [options.learned]
   *   Memória de quais termos se resolvem sem IA. Opcional: sem ela o
   *   pré-classificador só perde o terceiro sinal e roteia um pouco mais.
   */
  constructor(providers = [], { translate, refine, learned } = {}) {
    this.providers = providers;
    this.translate = translate ?? null;
    this.refine = refine ?? null;
    this.learned = learned ?? null;

    /** @type {Map<string, Candidate[]>} resultado FINAL por pedido, já peneirado */
    this.searchCache = new Map();
    /** @type {Map<string, Promise<Candidate[]>>} resultado final EM VOO, para não repetir */
    this.pendingSearch = new Map();
    /** @type {Map<string, Candidate[]>} o que os acervos devolveram, ainda cru */
    this.rawCache = new Map();
    /** @type {Map<string, Promise<Candidate[]>>} busca crua EM VOO */
    this.pendingRaw = new Map();
    /** @type {Map<string, Float32Array>} modelo já baixado e amostrado */
    this.pointsCache = new Map();
    /** @type {Map<string, Promise<Float32Array>>} download EM VOO */
    this.pendingPoints = new Map();
    /** @type {Map<string, string>} último candidato mostrado por termo */
    this.lastShown = new Map();
    /** @type {Map<string, {falhas: number, mudoAte: number}>} disjuntor por acervo */
    this.health = new Map();
    /** @type {Map<string, Promise<Rota>>} tradução EM VOO, disparada junto da busca */
    this.pendingRoute = new Map();
    /** @type {Map<string, object>} o que aconteceu na última resolução de cada termo */
    this.traces = new Map();

    this.cachedBytes = 0;
  }

  /**
   * O relato da última busca de um termo — quantos candidatos vieram, quantos
   * a peneira aprovou, se houve tradução e qual.
   *
   * Existe para o HUD, e só para ele. Nada na cascata lê isto: é observação,
   * não estado, e por isso pode sumir sem quebrar nada.
   *
   * @param {string} query
   */
  trace(query) {
    return this.traces.get(normalizeQuery(query)) ?? null;
  }

  use(provider) {
    this.providers.push(provider);
    return this;
  }

  /**
   * Adianta o trabalho de um termo sem mostrar nada.
   *
   * Chamado enquanto o usuário ainda digita: quando ele aperta Enter, a busca
   * já respondeu e o modelo já está amostrado, então a forma aparece na hora.
   * Silencioso por definição — aquecimento que falha não é erro, é só um
   * aquecimento que não serviu.
   *
   * @param {string} query
   * @param {number} count
   */
  async warm(query, count) {
    const key = normalizeQuery(query);
    if (!key) return;

    try {
      const candidates = await this.#gather(key, query);
      if (candidates.length === 0) return;

      // `preferWarm: false` — aquecer o que já está quente não aquece nada.
      const [first] = this.#order(key, candidates, false);
      await this.#points(first, count);
    } catch {
      /* aquecer é oportunista: quem falhar aqui tenta de novo no resolve */
    }
  }

  /**
   * @param {string} query
   * @param {number} count
   * @returns {Promise<{points: Float32Array, label: string, source: string, credit?: string}|null>}
   */
  async resolve(query, count) {
    const key = normalizeQuery(query);
    if (!key) return null;

    const candidates = await this.#gather(key, query);
    if (candidates.length === 0) return null;

    const winner = await this.#loadFirst(this.#order(key, candidates), count);
    if (!winner) return null;

    const { points, candidate } = winner;
    this.lastShown.set(key, candidate.key);

    // Aquece um candidato diferente para a PRÓXIMA vez que este termo for
    // pedido. É o que faz repetir "dog" trazer outro cachorro instantaneamente
    // em vez de pagar um download novo a cada repetição.
    queueMicrotask(() => this.warm(key, count));

    return {
      points,
      label: candidate.label,
      source: candidate.source,
      credit: candidate.credit,
    };
  }

  /**
   * Carrega o primeiro candidato que responder, escalonando os seguintes.
   *
   * Antes isto era estritamente serial: tenta um, espera falhar, tenta outro.
   * O problema é que a falha mais comum não é erro — é lentidão, e esperar o
   * timeout inteiro de um CDN ruim custava mais que o download em si.
   *
   * Os perdedores NÃO são cancelados de propósito: eles terminam sozinhos e
   * caem no cache. Um download que "chegou tarde" continua sendo um download
   * pago, e na próxima vez ele é o instantâneo.
   *
   * @param {Candidate[]} ordered
   * @param {number} count
   */
  async #loadFirst(ordered, count) {
    const pool = ordered.slice(0, MAX_LOAD_ATTEMPTS);
    const pending = new Set();
    let next = 0;
    let ultimoErro = null;

    const launch = () => {
      const candidate = pool[next++];
      const holder = {};
      holder.promise = this.#points(candidate, count).then(
        (points) => ({ ok: true, points, candidate, holder }),
        (error) => ({ ok: false, error, candidate, holder }),
      );
      pending.add(holder.promise);
    };

    launch();

    while (pending.size > 0) {
      let timer = 0;
      const racers = [...pending];
      if (next < pool.length) {
        racers.push(
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(HEDGE), HEDGE_DELAY_MS);
          }),
        );
      }

      const winner = await Promise.race(racers);
      clearTimeout(timer);

      if (winner === HEDGE) {
        launch();
        continue;
      }

      pending.delete(winner.holder.promise);
      if (winner.ok) return winner;

      ultimoErro = winner.error;
      console.warn(`[dustform] "${winner.candidate.label}" não carregou:`, winner.error);
      if (pending.size === 0 && next < pool.length) launch();
    }

    if (ultimoErro) console.error('[dustform] nenhum candidato carregou:', ultimoErro);
    return null;
  }

  /**
   * Nuvem de pontos de um candidato, com cache e sem download duplicado.
   *
   * O mapa de promessas em voo é o que faz o aquecimento valer: quando o
   * usuário aperta Enter no meio de um download que o `warm` começou, ele
   * espera AQUELE download em vez de disparar um segundo igual.
   *
   * @param {Candidate} candidate
   * @param {number} count
   * @returns {Promise<Float32Array>}
   */
  #points(candidate, count) {
    const cached = this.pointsCache.get(candidate.key);
    if (cached) {
      // Reinserir move a chave para o fim da ordem de iteração do Map, que é
      // o que transforma a política de despejo em LRU de verdade.
      this.pointsCache.delete(candidate.key);
      this.pointsCache.set(candidate.key, cached);
      return Promise.resolve(cached);
    }

    const flying = this.pendingPoints.get(candidate.key);
    if (flying) return flying;

    const provider = this.providers.find((p) => p.name === candidate.source);
    if (!provider) {
      return Promise.reject(new Error(`provider "${candidate.source}" sumiu`));
    }

    const promise = provider
      .load(candidate, count)
      .then((points) => {
        this.#remember(candidate.key, points);
        return points;
      })
      .finally(() => this.pendingPoints.delete(candidate.key));

    this.pendingPoints.set(candidate.key, promise);
    return promise;
  }

  /** Guarda a nuvem respeitando o teto de memória, despejando a mais antiga. */
  #remember(key, points) {
    this.pointsCache.set(key, points);
    this.cachedBytes += points.byteLength;

    while (this.cachedBytes > MAX_CACHED_BYTES && this.pointsCache.size > 1) {
      const [oldest, cloud] = this.pointsCache.entries().next().value;
      this.pointsCache.delete(oldest);
      this.cachedBytes -= cloud.byteLength;
    }
  }

  /**
   * O resultado final de um termo: candidatos já peneirados, prontos a sortear.
   *
   * @param {string} key  o pedido normalizado — a chave de tudo
   * @param {string} raw  o pedido como a pessoa digitou, com acento e caixa.
   *   Só o pré-classificador usa: é nele que mora a prova de "isto não é
   *   inglês", e `normalizeQuery` justamente apaga os acentos que a carregam.
   */
  #gather(key, raw) {
    const cached = this.searchCache.get(key);
    if (cached) return Promise.resolve(cached);

    // Sem esta linha, o aquecimento e o Enter disparariam a MESMA busca duas
    // vezes — o cache só é preenchido quando a primeira volta.
    const flying = this.pendingSearch.get(key);
    if (flying) return flying;

    const promise = this.#doGather(key, raw).finally(() =>
      this.pendingSearch.delete(key),
    );
    this.pendingSearch.set(key, promise);
    return promise;
  }

  /**
   * A cascata inteira de um termo, em três atos.
   *
   * ATO 1 — DECIDIR, DE GRAÇA, SE VALE IA. `needsRouting` responde na hora,
   * sem tocar a rede: o pedido tem marca de português? cabe todo no
   * vocabulário dos acervos? já se resolveu sozinho antes nesta máquina? A
   * pergunta importa porque o roteador é o único degrau que custa dinheiro.
   *
   * ATO 2 — BUSCAR E TRADUZIR AO MESMO TEMPO, quando o ato 1 disse que sim.
   * Este é o conserto que mais move o relógio. O desenho antigo era estrito:
   * busca crua -> ela volta vazia -> só então traduz -> busca de novo. Para
   * quem escreve em português isso são 1,3–1,7 s de busca condenada ANTES de
   * a tradução começar, e mais uma busca inteira depois — perto de 3,5 s para
   * descobrir que "cachorro" é "dog". Disparando junto, o custo vira
   * max(busca, tradução) em vez da soma, e a tradução chega pronta no
   * instante exato em que se descobre que ela era necessária.
   *
   *   Isso NÃO reintroduz o gasto que o desenho antigo evitava. "dog" e
   *   "chair" continuam sem pagar nada, porque o ato 1 os reconhece; quem
   *   paga é só o termo que a busca crua não ia resolver mesmo.
   *
   * ATO 3 — PENEIRAR CONTRA O QUE A PESSOA PEDIU, sempre. E aqui estava o
   * defeito que motivou tudo isto: quando a busca vinha da TRADUÇÃO, a
   * peneira julgava contra a palavra traduzida, não contra o pedido. Medido
   * em 08/09/2026 — "esp32 board" traduzia para "esp32", e aí a peneira,
   * julgando contra "esp32", aprovava alegremente "ESP32 DevKit Case": é uma
   * caixa, mas é uma caixa de esp32. O qualificador que a pessoa digitou —
   * a única coisa que ela acrescentou de propósito — morria na tradução.
   */
  async #doGather(key, raw) {
    // O relógio começa aqui, antes da tradução partir: o que o HUD mostra é
    // o tempo de PAREDE até a lista estar pronta, não a soma dos pedaços.
    const t0 = performance.now();
    const conhecido = (termo) => this.learned?.knows(termo) ?? false;
    const precisa = Boolean(this.translate) && needsRouting(raw, key, conhecido);

    // Disparada AGORA, sem await: ela corre ao lado da busca.
    const rotaEmVoo = precisa ? this.#route(key) : null;

    const crus = await this.#rawSearch(key);

    // A leitura do roteador melhora o julgamento da peneira, mas não vale
    // esperar por ela. As duas correm em paralelo e o roteador quase sempre
    // termina primeiro (~0,7 s contra 1,1–2,6 s da busca) — quase. O teto do
    // `/api/route` é de 8 SEGUNDOS, então uma chamada pendurada seguraria
    // aqui uma busca que já tinha dado certo, e a pessoa esperaria oito
    // segundos por uma dica opcional. Se não chegou a tempo, segue sem ela.
    const rota = rotaEmVoo ? await comCarencia(rotaEmVoo, ROUTE_GRACE_MS, ROTA_VAZIA) : ROTA_VAZIA;
    const tBusca = performance.now();

    let candidates = await this.#sift(key, crus, rota.leitura);
    let via = null;

    if (candidates.length === 0) {
      // Aqui, sim, esperar é obrigatório: sem candidato nenhum, a tradução
      // deixou de ser dica e passou a ser a única chance de responder.
      const rotaCompleta = rotaEmVoo ? await rotaEmVoo : ROTA_VAZIA;
      for (const alternativa of rotaCompleta.keywords) {
        const outra = normalizeQuery(alternativa);
        if (!outra || outra === key) continue;

        const outrosCrus = await this.#rawSearch(outra);
        if (outrosCrus.length === 0) continue;

        // `key`, e não `outra`: a peneira julga contra o PEDIDO, sempre. E
        // aqui a leitura já chegou por inteiro — a carência acima não vale
        // neste ramo, onde se esperou o roteador de propósito.
        const aprovados = await this.#sift(key, outrosCrus, rotaCompleta.leitura);
        if (aprovados.length > 0) {
          candidates = aprovados;
          via = outra;
          break;
        }
      }
    }

    // Aprendizado: um termo que se resolveu sem tradução nenhuma não precisa
    // pagar roteador na próxima vez. Um que precisou desaprende, para o caso
    // de ter entrado na lista por um acerto de sorte.
    if (candidates.length > 0 && !via) this.learned?.remember(key);
    else if (via) this.learned?.forget(key);

    this.traces.set(key, {
      termo: key,
      crus: crus.length,
      aprovados: candidates.length,
      leitura: rota.leitura,
      roteado: precisa,
      via,
      // Os dois relógios que importam, separados. Somados eles escondem qual
      // metade custa: o `msBusca` é rede em seis acervos, o `msPeneira` é uma
      // ida ao Haiku. Diagnósticos diferentes, consertos diferentes.
      msBusca: Math.round(tBusca - t0),
      msPeneira: Math.round(performance.now() - tBusca),
    });

    this.searchCache.set(key, candidates);
    return candidates;
  }

  /**
   * Uma tradução por termo, mesmo com aquecimento e Enter disputando.
   *
   * Sem esta fila, parar de digitar e apertar Enter logo em seguida pagaria
   * DUAS chamadas de LLM pelo mesmo termo — o cache do `router.js` só é
   * preenchido quando a primeira volta, e as duas partem antes disso.
   */
  #route(key) {
    const flying = this.pendingRoute.get(key);
    if (flying) return flying;

    const promise = Promise.resolve(this.translate(key))
      .then((rota) => rota ?? ROTA_VAZIA)
      // Roteador que falha não derruba nada: o termo simplesmente não foi
      // traduzido, e a busca crua segue valendo.
      .catch((error) => {
        console.warn('[dustform] roteador não opinou:', error);
        return ROTA_VAZIA;
      })
      .finally(() => this.pendingRoute.delete(key));

    this.pendingRoute.set(key, promise);
    return promise;
  }

  /**
   * A busca crua de um termo, sem peneira, com cache próprio.
   *
   * Separada da peneira de propósito: o que os acervos devolvem depende só do
   * termo, mas o que a peneira aprova depende da INTENÇÃO de quem pediu. São
   * dois caches com chaves diferentes, e juntá-los era o que fazia a busca
   * traduzida herdar o julgamento errado.
   */
  #rawSearch(term) {
    const cached = this.rawCache.get(term);
    if (cached) return Promise.resolve(cached);

    const flying = this.pendingRaw.get(term);
    if (flying) return flying;

    const promise = this.#askProviders(term)
      .then(({ candidates, completo }) => {
        // Ordenado ANTES de guardar: o cache vale para várias peneiradas do
        // mesmo termo, e a ordem é a mesma em todas elas.
        const ordenados = preRank(term, candidates);
        this.rawCache.set(term, ordenados);

        // A SEGUNDA ENTREGA. Quando o corte antecipado devolveu a lista sem
        // esperar um acervo lento, `completo` resolve depois com TUDO — e o
        // cache é reescrito. Sem isto, o retardatário era pago e descartado, e
        // o mesmo acervo lento pagaria de novo na busca seguinte do mesmo
        // termo; é o mesmo princípio do escalonamento de downloads, onde o
        // perdedor da corrida também termina e também vai para o cache.
        completo
          .then((todos) => {
            if (todos.length > ordenados.length) {
              this.rawCache.set(term, preRank(term, todos));
            }
          })
          .catch(() => {});

        return ordenados;
      })
      .finally(() => this.pendingRaw.delete(term));

    this.pendingRaw.set(term, promise);
    return promise;
  }

  /**
   * Passa os candidatos pela peneira, quando existe uma.
   *
   * Nada aqui pode piorar a busca: se o selecionador quebrar, a lista sai do
   * jeito que entrou. O único resultado que ele tem permissão de produzir do
   * nada é a lista VAZIA — e ela é uma resposta, não uma falha: significa
   * "nenhum destes é a coisa", que é o gatilho da tradução logo acima.
   *
   * @param {string} key   o pedido ORIGINAL, nunca a tradução
   * @param {Candidate[]} candidates
   * @param {string} [leitura] a interpretação que o roteador já fez do pedido
   * @returns {Promise<Candidate[]>}
   */
  async #sift(key, candidates, leitura = '') {
    // Um candidato só TAMBÉM é julgado. A pergunta com um só não é "qual" —
    // é "é este mesmo?", e é justamente aí que o erro passa sem disfarce:
    // "coisa de sentar" trazia um único modelo chamado "Wed, 17 Oct 2018
    // 19:26:44" e ele ia direto para a tela, sem ninguém olhar.
    if (!this.refine || candidates.length === 0) return candidates;

    try {
      return await this.refine(key, candidates, leitura);
    } catch (error) {
      console.warn('[dustform] selecionador falhou, seguindo sem ele:', error);
      return candidates;
    }
  }

  /**
   * Uma rodada de busca em todos os acervos gratuitos, ao mesmo tempo.
   *
   * Consulta TODOS em paralelo em vez de parar no primeiro que responder — é
   * o que faz a mesma palavra às vezes vir de um acervo e às vezes de outro.
   * Como esses providers custam zero, consultar todos não tem preço. Os
   * marcados `costly` ficam de fora e só entram se ninguém gratuito souber.
   *
   * DOIS TETOS, e eles medem coisas diferentes:
   *
   *   SEARCH_TIMEOUT_MS  o teto de quem FALHA. Teto por provider, nunca para
   *     o conjunto: com `allSettled` puro, o acervo mais lento define o tempo
   *     da busca inteira — e quando a Poly Pizza saiu do ar, toda consulta
   *     passou a custar os segundos do timeout dela.
   *
   *   EARLY_CUT_MS  o teto de quem já GANHOU. Se em pouco mais de um segundo
   *     já veio material suficiente de acervos diferentes, o retardatário
   *     deixa de ser esperado. Ele não é cancelado: continua, e o resultado
   *     dele ainda entra no `rawCache` para a próxima busca do mesmo termo.
   *
   * O `AbortController` não é enfeite do timeout: sem ele, a promessa perdia
   * a corrida mas a CONEXÃO continuava aberta, e o navegador só permite seis
   * por host. Seis buscas seguidas com um acervo pendurado e as próximas
   * ficavam na fila do navegador, atrás de requisições que ninguém mais quer.
   *
   * @returns {Promise<{candidates: Candidate[], completo: Promise<Candidate[]>}>}
   *   `candidates` é o que dava para entregar agora; `completo` resolve
   *   quando o último acervo responder, e é o que permite ao `#rawSearch`
   *   aproveitar o retardatário em vez de jogá-lo fora.
   */
  async #askProviders(term) {
    const free = this.providers.filter((p) => !p.costly && this.#healthy(p.name));

    const colhidos = [];
    const fontes = new Set();

    const rodadas = free.map((provider) => {
      const abort = new AbortController();
      const teto = setTimeout(
        () => abort.abort(new Error(`"${provider.name}" demorou demais`)),
        SEARCH_TIMEOUT_MS,
      );

      return Promise.resolve(provider.search(term, abort.signal))
        .then((achados) => {
          this.#report(provider.name, true);
          if (achados?.length) {
            colhidos.push(...achados);
            fontes.add(provider.name);
          }
        })
        .catch((error) => {
          // Um provider fora do ar não pode derrubar os outros.
          this.#report(provider.name, false);
          console.warn(`[dustform] "${provider.name}" falhou:`, error);
        })
        .finally(() => clearTimeout(teto));
    });

    // A promessa do corte só resolve se a condição valer NO INSTANTE do
    // disparo. Se não valer, ela nunca resolve e a corrida cai naturalmente
    // no `Promise.all` — que é o comportamento antigo, preservado para o
    // caso difícil, que é justamente onde esperar ainda compensa.
    const corte = new Promise((resolve) => {
      setTimeout(() => {
        const bastante =
          colhidos.length >= EARLY_CUT_MIN_CANDIDATES &&
          fontes.size >= EARLY_CUT_MIN_SOURCES;
        if (bastante) resolve();
      }, EARLY_CUT_MS);
    });

    const todasAsRodadas = Promise.all(rodadas);
    await Promise.race([todasAsRodadas, corte]);

    // Uma CÓPIA, porque `colhidos` continua sendo mutado pelos acervos que
    // ainda não responderam. Entregar a referência viva faria o chamador ver
    // a lista mudar de tamanho debaixo dele, e o `preRank` ordenaria um array
    // que ainda está crescendo.
    const agora = [...colhidos];
    const completo = todasAsRodadas.then(() => [...colhidos]);

    if (agora.length > 0) return { candidates: agora, completo };

    // Ninguém gratuito soube responder. Só aqui os pagos entram.
    for (const provider of this.providers.filter((p) => p.costly)) {
      try {
        const pagos = await provider.search(term);
        if (pagos.length > 0) return { candidates: pagos, completo: Promise.resolve(pagos) };
      } catch (error) {
        console.warn(`[dustform] "${provider.name}" falhou:`, error);
      }
    }

    // Mesmo vazio, `completo` continua valendo: um acervo que ainda não
    // respondeu pode ser o único que tinha a resposta.
    return { candidates: [], completo };
  }

  /**
   * Um acervo que falhou seguidamente sai do ar por um tempo.
   *
   * Um provider quebrado não custava latência (a busca é paralela e tem teto),
   * mas custava uma conexão e um timeout inteiro em toda consulta. Durante a
   * queda da Poly Pizza foram dezenas de chamadas condenadas antes de sair.
   */
  #healthy(name) {
    const state = this.health.get(name);
    return !state || Date.now() >= state.mudoAte;
  }

  #report(name, ok) {
    if (ok) {
      this.health.delete(name);
      return;
    }

    const state = this.health.get(name) ?? { falhas: 0, mudoAte: 0 };
    state.falhas += 1;
    if (state.falhas >= BREAKER_THRESHOLD) {
      state.mudoAte = Date.now() + BREAKER_COOLDOWN_MS;
      state.falhas = 0;
      console.warn(`[dustform] "${name}" fora do sorteio por 60 s`);
    }
    this.health.set(name, state);
  }

  /**
   * Ordena os candidatos: o primeiro é o que vai aparecer, o resto é reserva.
   *
   * Quatro regras, em ordem de força:
   *
   * 1. O último mostrado sai da disputa. Com poucos candidatos, o acaso
   *    repete com frequência incômoda, e repetição lê como bug.
   * 2. `preferWarm` escolhe de que lado da temperatura buscar. Para MOSTRAR,
   *    um candidato já baixado ganha: aparece na hora e não custa rede. Para
   *    AQUECER, é o contrário — quem já está quente não precisa de nada, e
   *    insistir nele faz o acervo encolher para os mesmos dois modelos.
   *    (Foi exatamente o que aconteceu quando as duas chamadas usavam a mesma
   *    preferência: seis pedidos de "dog" alternavam entre dois cachorros
   *    enquanto os outros catorze nunca eram tocados.)
   * 3. O acervo é sorteado antes do modelo, para que o mais populoso não
   *    domine (ver `#pick`).
   * 4. Dentro do acervo, o peso cai com a POSIÇÃO — e a posição é o ranking
   *    que a peneira devolveu. Era informação que o projeto já produzia,
   *    pagava e jogava fora: o sorteio uniforme antigo dava ao oitavo lugar
   *    a mesma chance do primeiro.
   *
   * @param {boolean} [preferWarm] true para mostrar, false para aquecer
   */
  #order(key, candidates, preferWarm = true) {
    const last = this.lastShown.get(key);
    const eligible = candidates.filter((c) => c.key !== last);
    const pool = eligible.length > 0 ? eligible : candidates;

    const lado = pool.filter((c) => this.#isWarm(c.key) === preferWarm);

    const lastSource = candidates.find((c) => c.key === last)?.source;
    const first = lado.length > 0 ? this.#pick(lado, lastSource) : this.#pick(pool, lastSource);

    // As reservas também saem por peso, não embaralhadas por igual: elas não
    // são decorativas — o escalonamento do `#loadFirst` começa a segunda em
    // paralelo depois de 1,2 s, e quando ela ganha a corrida é ELA que vai
    // para a tela. Reserva ruim é tão visível quanto primeira escolha ruim.
    return [first, ...weightedShuffle(pool.filter((c) => c !== first))];
  }

  /** Já baixado, ou baixando agora — nos dois casos não custa uma rede nova. */
  #isWarm(candidateKey) {
    return this.pointsCache.has(candidateKey) || this.pendingPoints.has(candidateKey);
  }

  /**
   * Sorteia um candidato em DOIS níveis: primeiro o acervo, depois o modelo.
   *
   * Um sorteio uniforme sobre a lista inteira deixaria o acervo mais populoso
   * dominar — "dog" traz 16 candidatos do Objaverse contra 12 da Poly Pizza,
   * e na prática saíam seis seguidos do mesmo lugar. Sortear o acervo antes
   * dá a cada um a mesma vez, que é o ponto de ter mais de um.
   *
   * O acervo, porém, não entra com peso igual: ele entra com o peso do MELHOR
   * candidato que tem. Sem isso, o nível de cima desfaria o de baixo — de
   * nada adianta a peneira colocar as placas ESP32 de verdade nas primeiras
   * posições se o acervo que só tem capinhas é sorteado com a mesma chance.
   */
  #pick(pool, lastSource) {
    if (pool.length === 1) return pool[0];

    const bySource = new Map();
    for (const [posicao, candidate] of pool.entries()) {
      if (!bySource.has(candidate.source)) bySource.set(candidate.source, { itens: [], melhor: posicao });
      bySource.get(candidate.source).itens.push(candidate);
    }

    const sources = [...bySource.keys()];
    const sourcePool =
      sources.length > 1 ? sources.filter((s) => s !== lastSource) : sources;
    const disputa = sourcePool.length > 0 ? sourcePool : sources;

    const source = sortearPorPeso(disputa, (nome) => rankWeight(bySource.get(nome).melhor));
    return sortearPorPeso(bySource.get(source).itens, (_, i) => rankWeight(i));
  }
}

/**
 * O peso de quem está na posição `i` de um ranking.
 *
 * Geométrico e não linear porque a confiança da peneira cai rápido: entre o
 * primeiro e o segundo há uma diferença de julgamento real, entre o sétimo e
 * o oitavo praticamente nenhuma. Com RANK_DECAY = 0,62 o primeiro leva perto
 * de 38% numa lista longa e o último ainda tem vez — que é exatamente o que
 * "sempre variado, mas geralmente certo" quer dizer.
 */
function rankWeight(posicao) {
  return RANK_DECAY ** posicao;
}

/**
 * Sorteia um item com probabilidade proporcional a `peso`.
 *
 * @template T
 * @param {T[]} lista
 * @param {(item: T, index: number) => number} peso
 * @returns {T}
 */
function sortearPorPeso(lista, peso) {
  if (lista.length === 1) return lista[0];

  const pesos = lista.map(peso);
  const total = pesos.reduce((soma, p) => soma + p, 0);
  if (!(total > 0)) return pickOne(lista);

  let sorteio = Math.random() * total;
  for (let i = 0; i < lista.length; i++) {
    sorteio -= pesos[i];
    if (sorteio <= 0) return lista[i];
  }
  return lista[lista.length - 1];
}

/**
 * Espera `promessa`, mas desiste de esperar depois de `ms` e devolve `padrao`.
 *
 * NÃO cancela nada: a promessa continua viva e ainda popula os caches de quem
 * a produziu. É a mesma ideia do escalonamento de downloads — deixar de
 * esperar não é a mesma coisa que jogar fora.
 */
function comCarencia(promessa, ms, padrao) {
  let relogio = 0;
  const carencia = new Promise((resolve) => {
    relogio = setTimeout(() => resolve(padrao), ms);
  });
  return Promise.race([promessa, carencia]).finally(() => clearTimeout(relogio));
}

function pickOne(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * Embaralha respeitando o ranking: sorteios sucessivos com peso decrescente.
 *
 * Substitui o Fisher-Yates puro, que tratava o primeiro aprovado da peneira e
 * o último como intercambiáveis. Continua aleatório — só deixou de ser cego.
 */
function weightedShuffle(list) {
  const restantes = [...list];
  const saida = [];

  while (restantes.length > 0) {
    const escolhido = sortearPorPeso(restantes, (_, i) => rankWeight(i));
    saida.push(escolhido);
    restantes.splice(restantes.indexOf(escolhido), 1);
  }

  return saida;
}

/**
 * Caixa baixa, sem acento, sem pontuação, espaços colapsados.
 *
 * Normalizar aqui — e não dentro de cada provider — é o que faz "Cachorro",
 * "cachorro" e "  cachorro!" caírem na MESMA entrada de cache.
 */
export function normalizeQuery(input) {
  return String(input ?? '')
    .normalize('NFD')
    // U+0300..U+036F: os diacríticos que o NFD separou da letra base.
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, ' ');
}
