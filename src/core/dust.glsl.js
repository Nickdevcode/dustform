/**
 * Shaders da nuvem de poeira.
 *
 * Decisão central: a física é ANALÍTICA, não simulada. Cada partícula calcula
 * sua posição direto de `uProgress` + sua própria semente, sem guardar estado
 * entre quadros. Isso custa uma limitação (não há colisão nem forças reais) e
 * paga três coisas que importam mais aqui: roda com centenas de milhares de
 * partículas, é determinístico (mesmo quadro = mesma imagem, ótimo pra
 * depurar) e dispensa o ping-pong de framebuffers do GPGPU.
 *
 * ⚠️ NÃO USE CRASE NOS COMENTÁRIOS DAQUI. Os dois shaders abaixo moram
 * dentro de template literals, e uma crase de markdown num comentário fecha a
 * string no meio do GLSL. O erro que aparece é de sintaxe JavaScript numa
 * linha qualquer do shader, sem nenhuma menção a crase — já quebrou o build
 * duas vezes. Cite identificador sem marcação: uPointerUp, não `uPointerUp`.
 *
 * Tudo que o roteiro de animação pede — escalonamento, mola com overshoot,
 * arco de voo, respiração, dissolução, o assentamento, e a reação ao cursor —
 * é expressável em função de t. Nada disso guarda estado entre quadros, e é
 * por isso que 180 mil partículas custam o mesmo que 180.
 */

export const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;      // 0 = na origem, 1 = na forma nova
  uniform float uPointSize;
  uniform float uPixelRatio;
  uniform float uViewportHeight;
  uniform float uIdle;          // 0 = formado e quieto, 1 = nuvem em repouso
  uniform float uDissolve;      // 0 = coeso, 1 = desmanchado
  uniform float uSettle;        // pulso 1->0 disparado quando a forma chega
  uniform float uMotionScale;   // respeita prefers-reduced-motion
  uniform float uCamDistance;   // distância atual da câmera ao centro
  uniform vec3  uDustColor;
  uniform vec3  uAccentColor;

  // ---- o cursor -----------------------------------------------------------
  // Em ESPAÇO DE CÂMERA, não de mundo. O mouse é um ponto na tela, e a tela é
  // o plano da câmera: comparar ali é comparar na mesma régua que o olho usa.
  // Em espaço de mundo a mesma conta daria uma bolha que gira junto com a
  // órbita, e a poeira reagiria a um cursor que não está mais debaixo dela.
  uniform vec3  uPointer;       // posição do cursor em espaço de câmera
  uniform vec3  uPointerUp;     // o "para cima" do mundo, visto pela câmera
  uniform float uPointerForce;  // 0 = sem cursor na tela, 1 = presente
  uniform float uPointerRadius;
  uniform float uPointerPush;   // o quanto afasta no plano da tela
  uniform float uPointerLift;   // o quanto levanta na vertical do mundo

  attribute vec3  aOrigin;   // de onde esta partícula saiu neste morph
  attribute vec3  aSeed;     // ruído estável por partícula
  attribute float aStagger;  // 0..1 — quando ela entra na viagem

  varying float vAlpha;
  varying vec3  vColor;
  varying float vCore;
  varying float vLift;   // o quanto o cursor mexeu com esta partícula

  const float PI = 3.14159265359;

  // Mola: passa do alvo e volta. É o que faz a chegada parecer massa com
  // inércia em vez de interpolação de planilha.
  float easeOutBack(float x, float springForce) {
    float c1 = springForce;
    float c3 = c1 + 1.0;
    float f = x - 1.0;
    return 1.0 + c3 * f * f * f + c1 * f * f;
  }

  void main() {
    // ---- 1. tempo local: nem todas partem juntas -------------------------
    // Reservamos uma fatia da linha do tempo para o escalonamento. Quem tem
    // aStagger alto começa depois, e o objeto parece crescer em onda.
    const float SPREAD = 0.45;
    float t = clamp((uProgress - aStagger * SPREAD) / (1.0 - SPREAD), 0.0, 1.0);

    // O overshoot da mola varia POR PARTÍCULA. Com uma constante só, 180 mil
    // pontos passam do alvo e voltam no mesmo instante, e o olho lê o
    // conjunto quicando como uma peça rígida. Espalhando a força entre 1,1 e
    // 2,3, cada uma quica um pouco diferente e o que se lê é matéria solta.
    float springForce = mix(1.10, 2.30, fract(aSeed.y * 31.7));
    float eased = easeOutBack(t, springForce);

    // ---- 2. viagem -------------------------------------------------------
    vec3 pos = mix(aOrigin, position, eased);

    // Arco: no meio do caminho a partícula é empurrada para fora do centro.
    // Sem isso, 150 mil pontos viajam em linha reta ao mesmo tempo e a
    // transição lê como "zoom", não como enxame.
    float arc = sin(t * PI);
    vec3 outward = normalize(mix(aOrigin, position, 0.5) + vec3(1e-4));
    pos += outward * arc * 0.42 * uMotionScale;

    // Uma torção leve no eixo Y durante o voo: dá sensação de volume 3D
    // mesmo antes da forma existir. O sentido do giro depende da semente —
    // metade da nuvem vai por um lado, metade pelo outro, e o encontro no
    // meio do caminho é o que faz parecer turbulência e não um carrossel.
    float spin = fract(aSeed.z * 13.31) > 0.5 ? 1.0 : -1.0;
    float swirl = arc * 0.6 * uMotionScale * spin;
    float c = cos(swirl), s = sin(swirl);
    pos.xz = mat2(c, -s, s, c) * pos.xz;

    // ---- 3. nada fica parado --------------------------------------------
    // Duas oitavas de senoide com fase própria por partícula. A segunda é
    // três vezes mais rápida e três vezes menor: sozinha, a primeira produz
    // uma ondulação lenta e regular demais, que a olho nu lê como respiração
    // de UM corpo em vez de agitação de muitos grãos.
    vec3 phase = aSeed * 6.2831;
    vec3 breathe = vec3(
      sin(uTime * 0.70 + phase.x),
      sin(uTime * 0.92 + phase.y),
      sin(uTime * 0.61 + phase.z)
    );
    breathe += 0.33 * vec3(
      sin(uTime * 2.30 + phase.y * 1.7),
      sin(uTime * 2.70 + phase.z * 1.3),
      sin(uTime * 1.90 + phase.x * 2.1)
    );
    // Formado respira de leve; em repouso a nuvem vagueia de verdade.
    pos += breathe * mix(0.014, 0.10, uIdle) * uMotionScale;

    // ---- 4. o assentamento ----------------------------------------------
    // Um pulso único que percorre a forma de dentro para fora quando ela
    // termina de chegar. Custa duas linhas e é o que dá o "tum" de massa
    // encostando: sem ele a viagem simplesmente PARA, e parar não é chegar.
    if (uSettle > 0.0) {
      vec3 outFromCenter = normalize(pos + vec3(1e-4));
      float wave = sin(length(pos) * 3.4 - uSettle * 9.0);
      pos += outFromCenter * wave * uSettle * 0.09 * uMotionScale;
    }

    // ---- 5. dissolução ---------------------------------------------------
    if (uDissolve > 0.0) {
      vec3 flee = normalize(pos + vec3(1e-4));
      pos += flee * uDissolve * 1.8 + breathe * uDissolve * 1.2;

      // A nuvem também RODA ao se desfazer, cada partícula um tanto. Fugir em
      // linha reta lê como explosão; fugir girando lê como algo se soltando.
      float twist = uDissolve * 0.9 * spin * uMotionScale;
      float cg = cos(twist), sg = sin(twist);
      pos.xz = mat2(cg, -sg, sg, cg) * pos.xz;
    }

    // ---- 6. o cursor passa, a poeira sente ------------------------------
    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);

    vLift = 0.0;
    if (uPointerForce > 0.0) {
      vec3 d = mvPosition.xyz - uPointer;

      // O eixo de profundidade pesa um terço. Com peso igual, a influência
      // seria uma bolha e só a fatia da nuvem exatamente na profundidade do
      // cursor reagiria — de frente, parece que o efeito falha. Comprimindo
      // z, a bolha vira um charuto apontado para dentro da tela: é a leitura
      // certa, porque o cursor não tem profundidade, ele tem um raio.
      float r = length(vec3(d.xy, d.z * 0.33));
      float near = exp(-(r * r) / (uPointerRadius * uPointerRadius));
      float influence = near * uPointerForce;

      // Cada partícula responde num tempo próprio, e as mais lentas ficam
      // para trás formando a esteira. Sem isso o campo inteiro sobe como uma
      // chapa, que é exatamente a aparência que se quer evitar.
      influence *= mix(0.55, 1.0, fract(aSeed.x * 7.77));

      // AFASTA POUCO, LEVANTA UM POUCO MAIS — e a AMPLITUDE dos dois é o que
      // separa "a poeira sentiu" de "a forma distorceu".
      //
      // Duas lições, nesta ordem:
      //
      // 1. Empurrar radialmente a partir de um pico gaussiano ABRE UM BURACO,
      //    porque toda partícula perto do centro foge do mesmo ponto. A
      //    primeira versão virou um holofote com uma cratera no meio do
      //    cachorro. Levantar não tem esse defeito: move a partícula e a
      //    vizinha na MESMA direção, então o que sai é uma lombada.
      // 2. Mesmo sem cratera, deslocamento SUSTENTADO deforma a silhueta —
      //    e a silhueta é o conteúdo. Foi o que o Nicolas viu e resumiu como
      //    "meio que distorce". Os valores caíram 4x depois disso: hoje o que
      //    carrega o efeito é o BRILHO, e o movimento é só o tempero.
      //
      // Os dois são uniforms, e não constantes, porque isto é calibragem de
      // gosto — dá para achar o ponto pelo console (dustform.cursor)
      // em vez de recompilar a cada tentativa.
      vec2 away = length(d.xy) > 1e-4 ? normalize(d.xy) : vec2(0.0, 1.0);
      mvPosition.xy += away * influence * uPointerPush * uMotionScale;

      // A vertical é a DO MUNDO, não a da tela. É a diferença entre a poeira
      // subir e a poeira só escorregar para o lado quando a cena está
      // inclinada — e é a razão de uPointerUp existir.
      mvPosition.xyz += uPointerUp * influence * uPointerLift * uMotionScale;

      vLift = influence;
    }

    // ---- 7. projeção e tamanho ------------------------------------------
    gl_Position = projectionMatrix * mvPosition;

    float depth = max(-mvPosition.z, 0.001);

    // Atenuação por perspectiva feita à mão: partícula longe encolhe.
    // O divisor 900 calibra o tamanho para uma tela de referência, de modo
    // que a densidade visual não mude entre um celular e um monitor 4K.
    float size = uPointSize * uPixelRatio * (uViewportHeight / 900.0) / depth;
    // Partícula em viagem incha um pouco: lê como energia. Sob o cursor,
    // idem — é o que faz o rastro do mouse ter brilho próprio.
    size *= 1.0 + arc * 0.5 + vLift * 0.55 + uSettle * 0.25;
    gl_PointSize = clamp(size, 1.0, 16.0);

    // ---- 8. profundidade vira opacidade ---------------------------------
    // O truque que constrói o volume: o fundo da nuvem apaga. Sem isso a
    // silhueta fica chapada e o objeto parece um adesivo.
    //
    // A faixa é ancorada na distância ATUAL da câmera, não em números fixos.
    // Com constantes, o gradiente cai fora da faixa real de profundidade
    // assim que o usuário dá zoom, e todas as partículas passam a receber o
    // mesmo fade — que é exatamente como se perde o volume.
    float shell = 2.4;
    float fade = smoothstep(uCamDistance + shell, uCamDistance - shell, depth);
    vAlpha = mix(0.06, 1.0, fade);
    vAlpha *= 1.0 - uDissolve * 0.65;

    // Em voo elas esquentam para o ciano; assentadas, voltam ao branco. O
    // cursor e o pulso de chegada usam a MESMA escala de energia — é um
    // vocabulário visual só: o que se move, acende.
    float energy = arc * 0.85 + uDissolve * 0.4 + vLift * 0.55 + uSettle * 0.5;
    vColor = mix(uDustColor, uAccentColor, clamp(energy, 0.0, 1.0));

    // Uma minoria brilha mais forte — quebra a uniformidade que denuncia
    // "isto foi gerado por um for". E cintila: o brilho fixo dessas mesmas
    // partículas, quadro após quadro, vira um padrão de pontinhos parados.
    float isCore = step(0.93, fract(aSeed.x * 17.13));
    float twinkle = 0.65 + 0.35 * sin(uTime * 3.1 + aSeed.z * 41.0);
    vCore = isCore * twinkle;
  }
`;

export const fragmentShader = /* glsl */ `
  uniform float uOpacity;
  uniform vec3  uAccentColor;

  varying float vAlpha;
  varying vec3  vColor;
  varying float vCore;
  varying float vLift;

  void main() {
    // Ponto redondo e macio. Sem textura: uma dependência a menos e um
    // fetch a menos por fragmento.
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;

    float soft = smoothstep(0.5, 0.0, d);
    soft = pow(soft, 1.7); // concentra o núcleo e alarga o halo

    // Sob o cursor a partícula puxa para o acento e ganha corpo. É feito no
    // fragment, e não no vertex, porque assim o brilho acompanha o halo em
    // vez de acender o quadrado inteiro do ponto.
    vec3 color = vColor + vCore * 0.35 + uAccentColor * vLift * 0.22;
    float alpha = soft * vAlpha * uOpacity * (1.0 + vCore * 0.6 + vLift * 0.45);

    gl_FragColor = vec4(color, alpha);

    #include <colorspace_fragment>
  }
`;
