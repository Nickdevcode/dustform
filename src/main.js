import './styles.css';

import { Director, State } from './animation/Director.js';
import { catalogProvider } from './shapes/CatalogProvider.js';
import { objaverseProvider } from './shapes/ObjaverseProvider.js';
import { polyHavenProvider } from './shapes/PolyHavenProvider.js';
import { sketchfabProvider } from './shapes/SketchfabProvider.js';
import { smithsonianProvider } from './shapes/SmithsonianProvider.js';
import { thingiverseProvider } from './shapes/ThingiverseProvider.js';
import { DustField } from './core/DustField.js';
import { Stage } from './core/Stage.js';
import { createLearnedTerms } from './shapes/learned.js';
import { knownTerms, primitiveLibrary } from './shapes/PrimitiveLibrary.js';
import { createRefiner } from './shapes/refiner.js';
import { createRouter } from './shapes/router.js';
import { cloudStats, makeNebula } from './shapes/sampling.js';
import { ShapeResolver } from './shapes/ShapeProvider.js';
import { Hud } from './ui/Hud.js';
import { Prompt } from './ui/Prompt.js';
import * as usage from './telemetry/Usage.js';

/**
 * A partir de quantas letras vale adiantar a busca de um termo.
 *
 * Duas é o menor tamanho que já é uma palavra ("no", "ok") em vez de alguém
 * no meio de digitar outra coisa.
 */
const MIN_WARM_LENGTH = 2;

/**
 * Quantas partículas.
 *
 * O número é escolhido pelo aparelho, não fixo: 150 mil pontos rodam liso num
 * desktop e derrubam um celular médio. `deviceMemory` não existe no Safari, e
 * por isso a largura de tela entra como segundo sinal — grosseiro, mas erra
 * para o lado seguro.
 */
function pickParticleCount() {
  const memory = navigator.deviceMemory ?? 4;
  const narrow = Math.min(window.innerWidth, window.innerHeight) < 700;

  if (narrow || memory <= 4) return 60_000;
  if (memory <= 8) return 120_000;
  return 180_000;
}

async function boot() {
  const canvas = document.getElementById('stage');
  const prefersReducedMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  ).matches;

  const count = pickParticleCount();

  const stage = new Stage(canvas);
  const field = new DustField({ count, reducedMotion: prefersReducedMotion });
  const director = new Director(field);

  stage.add(field.object3d);
  field.setViewport(stage.pixelRatio, stage.viewportHeight);
  stage.onFrame((elapsed, delta) => {
    director.update(elapsed, delta);
    field.setCameraDistance(stage.camera.position.length());
    // A poeira sente o cursor. O Stage já converteu a posição para a régua
    // certa neste mesmo quadro (ver `Pointer.js`).
    field.setPointer(stage.pointer.inView, stage.pointer.upInView, stage.pointer.force);
  });

  // A nuvem já nasce sendo alguma coisa: tela preta e vazia esperando input
  // é a diferença entre "está carregando?" e "olha isso".
  const nebula = makeNebula(count);
  field.morphTo(nebula);
  field.morphDuration = 3.4; // a primeira entrada é mais lenta, de propósito
  director.to(State.FORMING);

  stage.start();

  // Devolve a duração normal depois da entrada.
  setTimeout(() => {
    field.morphDuration = 2.4;
    director.to(State.IDLE);
  }, 3600);

  // Todos estes custam zero, então são consultados EM PARALELO e os
  // resultados entram no mesmo sorteio — é o que faz a mesma palavra vir ora
  // de um acervo, ora de outro. Providers pagos, quando existirem, entram
  // marcados com `costly` e só são acionados se ninguém aqui souber responder.
  const resolver = new ShapeResolver(
    [
      primitiveLibrary,
      catalogProvider,
      objaverseProvider,
      polyHavenProvider,
      sketchfabProvider,
      smithsonianProvider,
      thingiverseProvider,
    ],
    // Os dois degraus pagos, e eles resolvem problemas diferentes:
    //
    //   translate — ENDEREÇAR. "glóbulo vermelho" -> `red blood cell`, mais a
    //               leitura do pedido. Disparado EM PARALELO com a busca
    //               quando o pré-classificador local diz que o termo sai do
    //               vocabulário dos acervos (`needsRouting.js`).
    //   refine    — ESCOLHER. Entre o que a busca achou, o que de fato é a
    //               coisa pedida. Roda sempre que houver candidato, e julga
    //               contra o pedido ORIGINAL mesmo quando a busca veio de uma
    //               tradução.
    //
    // Os dois são opcionais por construção: sem chave de API, os endpoints
    // respondem 501, os dois se desligam sozinhos e a cascata volta a ser
    // exatamente o que era antes de existir IA no projeto.
    {
      translate: createRouter(),
      refine: createRefiner(),
      // A memória de quais termos dispensam IA. Vive no localStorage, some
      // sem consequência, e cada acerto dela é uma chamada que não acontece.
      learned: createLearnedTerms(),
    },
  );

  const prompt = new Prompt({
    form: document.getElementById('prompt'),
    input: document.getElementById('prompt-input'),
    status: document.getElementById('status'),
    credit: document.getElementById('credit'),
  });

  // O que está na tela agora. O HUD lê daqui; nada mais depende disso, e é
  // por isso que ele é uma variável solta e não estado de algum objeto.
  let formaAtual = null;

  const hud = new Hud(document.getElementById('hud'), {
    particulas: () => count,
    estado: () => director.state,
    forma: () => formaAtual,
    busca: () => resolver.trace(prompt.input.value.trim() || ultimoTermo),
    cache: () => ({
      formas: resolver.pointsCache.size,
      mb: (resolver.cachedBytes / 1e6).toFixed(1),
    }),
  });

  // Em tela pequena a nuvem é o conteúdo e o painel disputaria o espaço dela.
  // Continua a uma tecla de distância nos dois casos.
  hud.toggle(window.matchMedia('(min-width: 46rem) and (min-height: 34rem)').matches);

  /** O último termo submetido — o HUD precisa dele depois que o campo esvazia. */
  let ultimoTermo = '';

  stage.onFrame((_elapsed, delta) => hud.update(delta));

  prompt.setStatus(`experimente: ${knownTerms.slice(0, 5).join(', ')}`);

  prompt.on('typing', () => {
    if (director.state !== State.FORMING) director.to(State.LISTENING);
  });

  prompt.on('settle', (typed) => {
    if (director.state === State.LISTENING) {
      director.to(field.isMorphing ? State.FORMING : State.IDLE);
    }

    // AQUECIMENTO. A busca leva 1,3–1,7 s e o download do modelo, 0,4–1,7 s —
    // quase tudo rede parada. Quem parou de digitar por 900 ms provavelmente
    // vai apertar Enter, então esse tempo passa a correr AGORA, de graça, e o
    // Enter cai num cache quente.
    //
    // Termos de uma letra ficam de fora: são estágio de digitação, não pedido,
    // e cada um custaria uma rodada nos seis acervos.
    if (typed && typed.length >= MIN_WARM_LENGTH) resolver.warm(typed, count);
  });

  prompt.on('submit', async (query) => {
    ultimoTermo = query;
    prompt.setBusy(true);
    prompt.setStatus('procurando', 'working');
    prompt.setCredit('');
    director.to(State.SEARCHING);

    const startedAt = performance.now();

    // try/finally: sem ele, qualquer exceção aqui deixa o campo desabilitado
    // para sempre e o app só volta com F5. Aconteceu de verdade em 07/09.
    let shape = null;
    try {
      shape = await resolver.resolve(query, count);
    } catch (error) {
      console.error('[dustform] falha ao resolver a forma:', error);
    }
    // Toda consulta é medida, inclusive as que falham — são justamente as
    // falhas que dizem qual deve ser o próximo degrau da cascata.
    usage.record(query, {
      ok: Boolean(shape),
      source: shape?.source ?? null,
      ms: performance.now() - startedAt,
    });

    if (!shape) {
      // Não achou não é erro de sistema — é um estado do produto. A nuvem
      // volta a ser nebulosa em vez de ficar travada na forma anterior.
      prompt.setStatus('não achei essa. tente outra', 'error');
      prompt.setCredit('');
      formaAtual = null;
      try {
        await director.formInto(makeNebula(count));
        director.to(State.IDLE);
      } finally {
        prompt.setBusy(false);
      }
      return;
    }

    prompt.setStatus(shape.label, 'idle');
    prompt.setCredit(shape.credit);
    formaAtual = {
      label: shape.label,
      source: shape.source,
      // Pode vir `undefined` — a nuvem que o LRU despejou leva o registro
      // junto (ver `cloudStats`). O HUD sabe mostrar "—".
      malha: cloudStats.get(shape.points),
    };
    try {
      await director.formInto(shape.points);
    } finally {
      prompt.setBusy(false);
    }
  });

  // Redimensionar muda o tamanho aparente das partículas: o shader precisa
  // saber, ou a nuvem fica grossa no celular e rala no monitor grande.
  const syncViewport = () => field.setViewport(stage.pixelRatio, stage.viewportHeight);
  window.addEventListener('resize', syncViewport);
  new ResizeObserver(syncViewport).observe(canvas);

  // Console de medição. Não vira UI: é ferramenta de decisão, não recurso
  // do produto. Abra o DevTools e rode dustform.stats().
  window.dustform = {
    stats: usage.stats,
    export: usage.exportJson,
    reset: usage.reset,
    // Calibragem ao vivo da resposta ao cursor. Sem argumento, mostra os
    // valores atuais: dustform.cursor({ lift: 0.12 }) e olhe na hora.
    cursor: (ajustes) => field.setPointerFeel(ajustes),
  };

  prompt.focus();

  // Atalho de teclado que não atrapalha: qualquer letra volta o foco pro campo.
  //
  // O `h` do painel vem ANTES, e só vale quando o campo não está com o foco —
  // caso contrário digitar "hipopótamo" abriria e fecharia o HUD na primeira
  // letra. Fora do campo, `h` não tinha significado nenhum: era a única tecla
  // livre que já estava sendo desperdiçada.
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.activeElement === prompt.input) return;

    if (event.key === 'h' || event.key === 'H') {
      hud.toggle();
      return;
    }

    if (event.key.length === 1) prompt.focus();
  });
}

boot().catch((error) => {
  console.error('[dustform] falha no boot:', error);
  const status = document.getElementById('status');
  if (status) {
    status.textContent = 'seu navegador não conseguiu iniciar o webgl';
    status.dataset.tone = 'error';
  }
});
