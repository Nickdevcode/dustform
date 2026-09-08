# 🌫️ Dustform

> **Poeira que vira forma.** Você escreve alguma coisa e uma nuvem de partículas 3D se transforma nisso — dá pra girar, dar zoom e olhar de qualquer ângulo.

🌐 **No ar:** **[dustform-mu.vercel.app](https://dustform-mu.vercel.app)** — sem instalar nada, só abrir e escrever.

Tela preta, um campo de texto, e ~180 mil partículas que se reorganizam no que você pedir. Passe o mouse por cima e elas sentem.

No canto, um HUD conta o que está acontecendo por baixo: quantas partículas, quantos quadros por segundo, quanta geometria virou poeira, quantos modelos a busca achou e quantos sobreviveram ao julgamento da IA. Tecla `h` esconde.

---

## 🚀 Como rodar

```bash
npm install     # só na primeira vez
npm run dev     # abre em http://localhost:5173
```

E é isso. Escreva `no`, `torus`, `cubo`, `esfera` e aperte Enter. Arraste pra girar, role pra dar zoom, passe o mouse por cima pra mexer na poeira.

| Tecla | O que faz |
|---|---|
| `h` | mostra/esconde o HUD |
| qualquer letra | devolve o foco pro campo de texto |

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor local com hot reload |
| `npm run build` | Gera o `dist/` pronto pra publicar |
| `npm run preview` | Testa o build de produção localmente |
| `npm run build:index` | Regera o índice do Objaverse (baixa ~600MB, demora — só se precisar) |

### 📊 Medindo o uso

Abra o DevTools (F12) e rode:

```js
dustform.stats()    // taxa de acerto, por provider, e o que NÃO foi encontrado
dustform.export()   // o histórico cru em JSON
dustform.reset()    // limpa
```

A lista de `naoEncontrados` é a lista de compras do próximo degrau: é literalmente o que os acervos atuais não cobrem. Fica no seu navegador, sem servidor de analytics.

---

## 🧠 Como funciona

O projeto tem **duas metades que não se conhecem** — e é isso que faz ele ser barato e extensível:

```
você digita  →  [ gerador de forma ]  →  nuvem de pontos  →  [ motor de partículas ]
                  troca sem tocar                              nunca muda
                  no motor
```

### O motor de partículas (`src/core/`)

A física é **analítica**, não simulada. Cada partícula calcula onde está direto de `uProgress` + a própria semente, dentro do vertex shader, sem guardar estado entre quadros.

Isso custa uma limitação (sem colisão, sem forças reais) e paga três coisas que importam mais aqui:

- 🏎️ roda com centenas de milhares de partículas
- 🎯 é determinístico — mesmo quadro, mesma imagem, ótimo pra depurar
- 🪶 dispensa o ping-pong de framebuffers que um GPGPU exigiria

| Arquivo | Papel |
|---|---|
| `Stage.js` | Renderer, câmera, órbita e o laço de animação |
| `DustField.js` | Os buffers e o material. Expõe `morphTo(pontos)` |
| `dust.glsl.js` | Os shaders — escalonamento, mola, arco, respiração, dissolução |

### O gerador de forma (`src/shapes/`)

Qualquer coisa que produza forma implementa o mesmo contrato (`ShapeProvider.js`) e entra numa **cascata ordenada por custo**: o que é grátis e instantâneo tenta primeiro, e só o que ninguém resolveu chega a custar dinheiro.

| Provider | Acervo | Custo |
|---|---|---|
| `PrimitiveLibrary` | cubo, esfera, torus, nó… | grátis, instantâneo |
| `CatalogProvider` | ~10 mil da Poly Pizza (busca livre) | grátis |
| `ObjaverseProvider` | 1151 categorias do Objaverse/Ai2 | grátis |
| `PolyHavenProvider` | ~520 modelos CC0 de alta fidelidade | grátis, sem chave |
| `SketchfabProvider` | **1 milhão+** de modelos CC | busca pública; download precisa de token |
| `SmithsonianProvider` | ~1.900 peças de museu, CC0 | chave grátis |
| `ThingiverseProvider` | **milhões** de modelos de impressão 3D (STL) | token de app |
| `router` (roteador) | Haiku 4.5 traduzindo intenção em palavra-chave | US$ 0,0005 por termo novo, zero em repetido |
| `refiner` (peneira) | Haiku 4.5 escolhendo, entre o que a busca achou, o que **é** a coisa | US$ 0,0015 por termo novo, zero em repetido |

Os seis acervos gratuitos são consultados **em paralelo** e os resultados entram no mesmo sorteio. Os dois degraus pagos vêm depois: a **peneira** julga o que a busca trouxe, e o **roteador** só é chamado quando não sobrou nada.

> 💡 A Poly Haven é o único acervo sem índice versionado: o catálogo é pequeno e buscado ao vivo, então modelo novo publicado por eles aparece sozinho. E como o `.gltf` deles separa geometria de textura, trocamos toda textura por um pixel transparente no carregamento — o download cai de ~700KB para ~83KB, já que textura nenhuma vira partícula.

### ⏱️ Um acervo fora do ar não pode derrubar os outros

Toda chamada externa tem timeout (4s no servidor), e cada acervo tem um teto próprio na busca (3,5s no cliente). O `Promise.race` por provider é deliberado: com `allSettled` puro, o acervo mais lento define o tempo da busca inteira.

Isso não é teórico — a API da Poly Pizza saiu do ar no meio do desenvolvimento, e sem esses tetos ela pendurava a conexão, enfileirava o dev server e travava o app inteiro. Com eles, ela simplesmente deixou de aparecer no sorteio e os outros cinco seguiram.

### 🎲 Variedade sem custo

O desenho separa **buscar** de **carregar**:

```
search(termo)  → muitos candidatos   ← caro, fica em cache
load(candidato) → nuvem de pontos    ← sob demanda, também em cache
```

É isso que permite pedir `dog` cinco vezes e ver cinco cachorros diferentes **sem gastar cinco consultas**. A busca acontece uma vez; o sorteio entre os candidatos é de graça. E como os dois acervos respondem juntos, às vezes vem da Poly Pizza, às vezes do Objaverse.

O sorteio ainda exclui o último mostrado — sem isso, com poucos candidatos, repetir o mesmo objeto lê como bug em vez de acaso.

### ⚡ O tempo mora na rede, não na CPU

Medido em 07/09/2026, e o número mandou no desenho:

| Etapa | Custo real |
|---|---|
| Busca nos seis acervos (paralela) | 1,3–1,7 s |
| Download do `.glb` escolhido | 0,4–1,7 s |
| Parse + amostragem + Morton | ~115 ms |

Ou seja: **otimizar CPU aqui não resolve nada.** O que resolve é fazer a rede acontecer antes do Enter.

**Aquecimento.** Quem para de digitar por 900 ms provavelmente vai apertar Enter. Nesse instante o `settle` dispara `resolver.warm(termo)`, que faz a busca inteira e já baixa e amostra um modelo. O Enter cai num cache quente.

Medido, mesmo termo, mesma sessão:

| | Tempo até a forma |
|---|---|
| Enter imediato (sem aquecimento) | 1.561 – 3.609 ms |
| Enter depois do aquecimento | **21 – 32 ms** |

E cada forma mostrada aquece **outra** em segundo plano, então repetir o termo para ver outro modelo também sai instantâneo.

**Corrida escalonada no download.** Se o modelo escolhido não chegou em 1,2 s, o próximo candidato começa em paralelo e quem chegar primeiro ganha. O perdedor não é cancelado: termina, vai pro cache, e na próxima vez é ele o instantâneo.

**Três vazamentos que o aquecimento expôs**, todos consertados:

- O download no cliente **não tinha timeout nenhum** — um CDN pendurado travava aquela forma para sempre. O mesmo defeito que derrubou o app quando a Poly Pizza caiu, só que do lado de cá.
- O teto de 12 MB era conferido **depois** de baixar o arquivo. Agora vem do `content-length`, antes do corpo.
- O `pointsCache` não tinha teto. Cada forma são 2,2 MB; uma sessão longa acumulava centenas de megabytes. Agora é LRU com 48 MB.

Mais três economias de graça: materiais e texturas são **pulados no parse** (um plugin do `GLTFLoader` — nuvem de partículas não usa nem uma coisa nem outra), a ordenação de Morton virou **radix sort** (23 ms → linear, sem chamar comparador JS 180 mil vezes), e um acervo que falha três vezes seguidas **sai do sorteio por 60 s**.

### 🔍 Casar palavra não é achar

Os acervos casam texto, e texto engana. Medido em 08/09/2026, com o piso antigo:

```
arthur morgan hat →  Cowboy hat | Pirate hat | Safari Hat      (casou "hat")
red blood cell    →  Fire Alarm | Food Apple 01                (casou a tag "red")
cachorro          →  Coleira de Cachorro                       (é a coleira)
```

Nenhuma dessas buscas **falhou** — todas responderam, com cara de acerto. E como responderam, o roteador nunca era consultado. Dois consertos, em camadas diferentes:

**1. Piso proporcional (grátis, `api/_relevance.js`).** A regra antiga era "casou qualquer palavra do pedido, está dentro". Vira: com 2+ palavras, precisa casar pelo menos duas, e metade quando o pedido é longo. `Cowboy hat` casa 1 de 3 em "arthur morgan hat" — cai fora. Ganha o modelo que casa **mais** palavras, e essa contagem domina qualquer bônus de polycount.

De quebra, as três cópias de `singular()` viraram um módulo só. O prefixo `_` mantém o arquivo fora das rotas da Vercel.

**2. A peneira (`api/select.js`).** O Haiku recebe os títulos que a busca achou e devolve os que **realmente** são o objeto pedido. Ele não escolhe um — peneira, e o sorteio de variedade continua rodando por cima dos aprovados.

Dois detalhes que a medição obrigou:

- **Vai junto a categoria, não só o título.** O Objaverse devolve modelos chamados `My model`, `Scooby_Intro`, `439 新加坡貓` — que são cachorros de verdade. Julgar pelo título descartaria todos. A categoria LVIS é curada e o prompt manda confiar nela acima do rótulo.
- **A peneira roda ANTES do roteador.** Errar sem estar vazio é diferente de estar vazio, e é a peneira que transforma um no outro: `cachorro → Coleira de Cachorro → (peneira esvazia) → roteador → dog`. Na ordem inversa, "cachorro" morreria num "não achei" com a resposta certa a uma tradução de distância.

> ⚠️ **Uma reversão honesta.** A peneira só rodava a partir de duas palavras, pra economizar. A primeira medição desmentiu: `cachorro`, uma palavra, trouxe uma coleira. Acervo que casa texto erra igual com uma palavra e com três — muda só o disfarce. A trava saiu.

### 🧭 Quando vale acordar a IA

A IA aqui custa dinheiro, e a pergunta mais importante do projeto não é *o que perguntar a ela* — é **quando perguntar**. O desenho antigo respondia isso da forma mais econômica possível e pagava caro em relógio:

```
busca crua → volta vazia → traduz → busca de novo
1,3–1,7 s      (só aqui)    0,7 s      1,3–1,7 s     ≈ 3,5 s
```

Três segundos e meio para descobrir que `cachorro` é `dog`. E o pior: o primeiro degrau era uma busca **condenada desde o início** — nenhum dos seis acervos é de língua portuguesa.

O conserto não foi chamar sempre. Foi **saber antes, de graça, quando a busca crua vai falhar** — e nesse caso disparar a tradução *em paralelo* com ela. Quem responde isso é `needsRouting.js`, com três sinais que custam zero:

| Sinal | O que prova | Exemplo |
|---|---|---|
| Marca ortográfica não-inglesa | o pedido não é inglês, e os seis acervos são | `elefante`, `coração` |
| Palavra funcional de PT/ES | é uma frase, não um substantivo | `aquele bicho de tromba` |
| Cabe no vocabulário dos acervos | a busca crua entende sozinha | `dog`, `chair`, `guitar` |

O vocabulário é gerado, não escrito à mão: são as 1.146 palavras das categorias LVIS do índice do Objaverse (`src/shapes/catalog-words.js`, regerado por `npm run build:index`). É literalmente a lista de substantivos concretos que um catálogo de modelo 3D conhece.

E há um quarto sinal, que a máquina aprende sozinha: **termo que se resolveu sem ajuda nunca mais paga**. `castle` não está no LVIS mas acerta na Poly Pizza — na primeira vez ele gasta uma tradução, e a partir da segunda entra na mesma faixa de `dog` (`learned.js`, `localStorage`).

O resultado é que o custo caiu exatamente sobre quem não precisava dele, e a latência caiu de soma para máximo:

```
                    busca crua  ─────────────┐
"cachorro"                                   ├→ peneira → forma
                    tradução    ────┘        │
                                    ≈ 2,0 s
```

> 💡 **A tradução não segura a busca.** Se o roteador não respondeu em 900 ms depois de a busca terminar, a peneira julga sem a dica dele. O teto do `/api/route` é de 8 segundos, e sem essa carência uma chamada pendurada faria a pessoa esperar oito segundos por algo *opcional*.

### 🔌 O caso ESP32: quando "achou" é pior que "não achou"

Medido em 08/09/2026. Buscar `esp32` traz 18 modelos, todos casando a palavra perfeitamente:

```
thingiverse → ESP32 Cam housing · Esp32 wroom case · ESP32-CAM case · ESP32 DevKit Case …
sketchfab   → ESP32 · ESP32 WROOM 32 · ESP32 Wroom · Adafruit HUZZAH32 ESP32 Feather …
```

Metade são **caixinhas onde um ESP32 mora**. Nenhuma busca falhou, o roteador nunca foi chamado, e o sorteio entre acervos dava 50% de chance de a tela mostrar uma capa de plástico para quem pediu uma placa. Escrever `esp32 board` funcionava — e é exatamente esse "funcionava, mas eu tive que ajudar" que motivou esta rodada.

Três consertos, em três camadas diferentes:

**1. A peneira aprendeu o que é acessório.** Case, capa, suporte, base, coleira, housing, enclosure, holder, mount: são o *negativo* do objeto, o vazio com a forma dele — e todos repetem o nome inteiro do objeto no título, então passam em qualquer piso textual. A regra agora é explícita e vem primeiro no prompt.

| | antes | depois |
|---|---|---|
| `esp32` | 18 aprovados (todas as caixas incluídas) | **7**, e nenhuma caixa |
| `cachorro` | 16 aprovados (coleira, chaveiro, cachorro-quente) | **8**, só cachorros |

A inversão também vale: quem escreve `esp32 case` continua recebendo as caixas. O acessório só é punido quando o pedido não o menciona.

**2. A peneira julga contra o PEDIDO, nunca contra a tradução.** Este era um defeito de verdade. Quando a busca vinha do roteador, `#sift` recebia a palavra traduzida — então `esp32 board` virava `esp32`, e a peneira, julgando contra `esp32`, aprovava alegremente um `ESP32 DevKit Case`. O qualificador que a pessoa acrescentou de propósito, a única informação que ela deu além do nome, morria na tradução. Hoje o pedido original atravessa a cascata inteira.

**3. O ranking parou de ser jogado fora.** A peneira sempre devolveu os aprovados *do melhor para o pior* — e o sorteio antigo reembaralhava tudo por igual, dando ao oitavo lugar a mesma chance do primeiro. Agora o peso cai geometricamente com a posição, nos dois níveis do sorteio: o acervo entra com o peso do melhor candidato que tem, e o modelo com o peso do próprio lugar. Continua variado; deixou de ser cego.

Antes de qualquer IA ainda roda um **pré-ranqueamento local e grátis** (`prerank.js`), que ordena por palavras casadas e desce o que parece acessório. Ele importa o mesmo módulo de relevância que os handlers de `api/` usam. Serve a três coisas: decide quem sobrevive ao corte de 28 candidatos, desempata os que a peneira considera igualmente certos, e é a **única** ordenação que existe quando não há chave de API.

### 🇧🇷 Português e inglês, os dois de primeira classe

Não é tradução automática colada por cima — é uma decisão que aparece em quatro lugares:

- O **pré-classificador** trata marca de português como prova de que a busca crua vai falhar, e adianta a tradução por causa disso.
- O **roteador** recebe a instrução de traduzir *a coisa*, não a palavra, e de preservar o qualificador: `esp32 board` vira `["esp32 development board", "esp32 devkit", "microcontroller board"]`, do mais fiel ao mais genérico — nunca o contrário.
- Ele devolve também uma **leitura** do pedido, em uma frase (`"a placa microcontroladora ESP32 em si, não a caixa dela"`), que viaja de graça na mesma chamada e vira o alvo contra o qual a peneira julga.
- A **peneira** julga pelo objeto e nunca pela língua do título. Muito acervo é brasileiro: `Cachorro Caramelo Lowpoly` é um acerto perfeito para `dog`, e `Coleira de Cachorro` é um erro para `cachorro`.

> ⚠️ **A URL do roteador carrega uma versão** (`&v=2` em `router.js`). A resposta dele fica 30 dias no CDN e a chave do cache é a URL inteira — mudar o prompt sem mudar a URL serve por um mês a tradução decidida pelo prompt velho, num cache que não está na máquina de ninguém. É o mesmo defeito que já mordeu a peneira duas vezes, com um cache muito mais difícil de limpar. **Ao editar o `SYSTEM` de `api/route.js`, suba `ROUTE_VERSION` e a chave do `localStorage`.**

### O proxy (`api/shape.js`)

A chave da API **nunca** toca o navegador — a própria doc da Poly Pizza avisa que chave no cliente é farejada em minutos. O proxy consulta o catálogo e devolve pro front só a URL do modelo e o texto de atribuição.

O `.glb` em si **não passa pelo proxy**: o CDN deles responde com CORS liberado (verificado), então o navegador baixa direto. É isso que mantém a banda do nosso servidor perto de zero.

Em produção a Vercel expõe `api/shape.js` como função serverless sozinha. Em dev, um plugin do Vite monta o **mesmo módulo** como middleware — nada de mock que diverge do que vai pro ar.

---

## ✨ Os detalhes que fazem a diferença

Quatro decisões que separam "nuvem de partículas genérica" de algo que parece vivo:

- **🧭 Ordenação por curva de Morton.** *O detalhe mais invisível e mais decisivo.* A partícula `i` viaja do ponto `i` da forma antiga pro ponto `i` da nova. Se as duas nuvens estiverem em ordem arbitrária, cada partícula atravessa a tela até um destino sem relação com sua origem e a transição vira ruído embolado. Morton mapeia posição 3D em índice 1D preservando vizinhança — então cada partícula acha um alvo perto de onde já estava, e o enxame parece *se reorganizar* em vez de se teletransportar.
- **🌊 Escalonamento por altura.** Elas não chegam todas juntas: sobem em onda, e o objeto parece crescer.
- **🪃 Mola com overshoot.** Chegada com `easeOutBack`, nunca interpolação linear. Passa do alvo e volta — lê como massa com inércia.
- **💓 Nada fica parado.** Micro-jitter permanente. Matéria congelada parece imagem; matéria que treme parece holograma.

E um que só se nota quando falta: **o fade de profundidade é ancorado na distância atual da câmera**, não em números fixos. Com constantes, o gradiente cai fora da faixa real assim que você dá zoom, todas as partículas recebem o mesmo fade — e o volume 3D some.

---

### 🖐️ A poeira sente o cursor

Passe o mouse por cima e as partículas próximas **sobem**, abrem caminho e acendem. Tira o mouse e elas voltam. No celular vale o dedo.

A decisão que governa o efeito inteiro é **em qual régua comparar o cursor com a partícula**. A tentação é converter o cursor para espaço de mundo — lançar um raio, cruzar com um plano, ter uma coordenada bonita. Fica errado: o mundo gira junto com a órbita, e a bolha de influência gira com ele. Você mexe o cursor num canto, arrasta pra girar a cena, e a poeira continua reagindo a um cursor que não está mais ali.

A régua certa é **espaço de câmera**. O cursor é um ponto na tela, a tela é o plano da câmera, e comparar ali é comparar do jeito que o olho compara. Nem precisa de raycaster: com o fov e a proporção da tela, um ponto em NDC vira coordenada de câmera em duas multiplicações (`src/core/Pointer.js`).

Três detalhes que separam "reage ao mouse" de "sente o mouse":

- **O eixo de profundidade pesa um terço.** Com peso igual, a influência é uma bolha, e só a fatia da nuvem exatamente na profundidade do cursor reage — de frente, parece que o efeito falhou. Comprimindo Z, a bolha vira um charuto apontado para dentro da tela, que é a leitura certa: o cursor não tem profundidade, ele tem um raio.
- **Quem carrega o efeito é o brilho; o movimento é tempero.** Isto levou duas correções, nesta ordem:
  1. Empurrar radialmente a partir de um pico gaussiano **abre um buraco** — toda partícula perto do centro foge do mesmo ponto. A primeira versão virou um holofote com uma cratera no meio do cachorro. Levantar não tem esse defeito: move a partícula e a vizinha na mesma direção, então sai uma lombada.
  2. Mesmo sem cratera, **deslocamento sustentado deforma a silhueta — e a silhueta é o conteúdo.** Veredito do Nicolas ao ver rodando: *"meio que distorce"*. Os valores caíram 4×. Hoje o deslocamento é quase imperceptível sozinho e serve só para dar peso ao realce.
- **A vertical é a do mundo, não a da tela.** É a diferença entre a poeira subir e a poeira escorregar de lado quando a cena está inclinada.

E a presença é perseguida, nunca chaveada: tirar o mouse da janela com um `if` faria centenas de milhares de partículas voltarem ao lugar no mesmo quadro — um estalo que denuncia que aquilo é um efeito. Entra rápido, sai devagar.

> 🎚️ **Ache o seu ponto pelo console.** Os três números são uniforms, não constantes, porque isto é calibragem de gosto — e gosto não se acerta lendo código:
>
> ```js
> dustform.cursor()                    // mostra os valores atuais
> dustform.cursor({ lift: 0.12 })      // levanta mais, na hora
> dustform.cursor({ push: 0, raio: 0.6 })  // só brilho, num raio maior
> ```
>
> Padrão: `push 0.028`, `lift 0.065`, `raio 0.45`. Acima de ~`0.15` de `lift` a silhueta começa a deformar de novo.

### 🎬 O que mudou nas animações

Tudo continua **analítico**: nenhuma dessas coisas guarda estado entre quadros, e é por isso que 180 mil partículas custam o mesmo que 180.

| | Antes | Agora | Por quê |
|---|---|---|---|
| Mola de chegada | overshoot igual pra todas | força sorteada por partícula (1,1–2,3) | com uma constante, 180 mil pontos quicam no mesmo instante e o conjunto lê como peça rígida |
| Torção no voo | todas pro mesmo lado | metade pra cada lado, pela semente | um sentido só lê como carrossel; dois, como turbulência |
| Micro-jitter | uma senoide | duas oitavas (a 2ª 3× mais rápida, 3× menor) | a oitava única ondula regular demais — lê como respiração de *um* corpo, não agitação de muitos grãos |
| Chegada | a viagem simplesmente parava | pulso que percorre a forma de dentro pra fora | parar não é chegar; o pulso é o "tum" de massa encostando |
| Dissolução | fuga radial | fuga radial + giro | fugir reto lê como explosão; fugir girando, como algo se soltando |
| Núcleos brilhantes | brilho fixo | cintilam | brilho fixo nas mesmas partículas vira um padrão de pontinhos parados |
| Giro automático | ligava/desligava no seco | velocidade perseguida | soltar o arrasto e a cena partir na velocidade cheia, numa direção que não era a sua, dá um tranco |

> ⚠️ **Se você mexer na mola do shader, mexa na do `DustField` junto.** `#freezeIntoOrigins` reproduz a interpolação do vertex shader na CPU para congelar onde cada partícula está quando a forma troca no meio de uma viagem. Desde que o overshoot passou a variar por partícula, as duas contas precisam ler a MESMA semente — usar a constante antiga de um lado dá um salto visível, proporcional a quão longe aquela partícula estava da média.

### 🧵 O engasgo que não aparecia em nenhuma média

O HUD entregou um número que ninguém tinha olhado: **decodificar e amostrar um modelo custa 50–170 ms**, e isso acontecia na mesma thread que roda o laço de animação — sempre no pior instante, no meio da dissolução, que é exatamente quando o olho está acompanhando o movimento. Dez quadros perdidos num intervalo de 320 ms não movem um FPS médio e qualquer pessoa enxerga.

O download, o `parse` e a amostragem foram inteiros para um **Web Worker** (`sampler.worker.js`, dois em rodízio). A nuvem volta como **transferível** — o buffer muda de dono em vez de ser copiado, senão os 2,2 MB de uma nuvem de 180 mil pontos voltariam pelo ralo na cópia.

Os dois lados chamam `loadScene()` e `sampleSurface()`, os mesmos módulos. Isso importa: **se o worker não puder ser criado, o trabalho é refeito na thread principal e o resultado é idêntico, não parecido.** Vale o mesmo princípio do roteador e da peneira — ausência de recurso não é modo de erro, é o app de antes, só menos fluido.

De quebra, o carregamento dos quatro formatos, que estava espalhado por quatro providers, virou um módulo só (`loadScene.js`) — inclusive o caminho da Poly Haven, que baixa `.gltf` e `.bin` separados e troca cada textura por um pixel transparente antes que ela saia da máquina.

### 🚦 Outros cortes de relógio

- **A busca não espera mais o retardatário.** Havia um teto para quem *falha* (3,5 s por acervo); faltava um para quem já *ganhou*. Passados 1,1 s, se já vieram 10+ candidatos de 2+ acervos diferentes, a busca segue sem o último. Ele não é cancelado — termina, entra no cache, e na próxima busca do mesmo termo já está lá.
- **O timeout da busca virou `AbortController` de verdade.** Antes a promessa perdia a corrida e a **conexão continuava aberta**. O navegador só permite seis por host: bastavam algumas buscas com um acervo pendurado para as próximas ficarem na fila atrás de requisições que ninguém mais queria.
- **`preconnect` para os CDNs dos modelos.** Abrir DNS + TLS custa 100–300 ms na primeira conexão, e isso acontecia no instante do download, com a pessoa esperando. Agora acontece enquanto ela lê a tela.
- **O corte de candidatos ficou justo.** A peneira recebe no máximo 28, e a lista chega concatenada por provider — cortar pelo tamanho não cortava os piores, cortava os **últimos acervos inteiros**. Com 50 candidatos, o Thingiverse e o Smithsonian simplesmente não eram julgados. Agora a lista é intercalada em rodízio antes do corte.

> 🔬 **Uma hipótese que a medição derrubou.** Achei que a peneira demorava por escrever índices demais, e limitei a saída a 12. O relógio quase não mudou: 2,0 s viraram 1,9 s. O custo dela é o prompt fixo e o tempo até o primeiro token, não o tamanho da resposta. O limite ficou — 12 modelos já são mais variedade do que alguém percebe numa sessão — mas ele **não** é a otimização que eu pensei que era. Quem esconde a peneira de verdade continua sendo o aquecimento.

### 📟 O HUD

Um painel no canto, `h` para esconder. Mostra o que a máquina já sabia e não contava:

```
partículas   180.000
quadros      69/s · pico 16 ms
forma        ESP32
acervo       sketchfab
malha        1.628 tri · 48 ms
busca        18 → 5 · 1374+1941 ms
ia           peneira + roteador (não precisou)
leitura      a placa microcontroladora ESP32 em si, não a caixa dela
cache        3 formas · 6.5 MB
estado       formed
```

A linha `busca` é a mais útil: **quantos candidatos vieram → quantos sobreviveram**, e os dois relógios separados (rede nos seis acervos + a ida ao Haiku). Somados eles escondem qual metade custa; separados, cada um aponta para um conserto diferente. A linha `ia` distingue os três estados que importam — só peneira, peneira com roteador que não precisou entrar, e peneira com roteador que *foi* quem trouxe os candidatos.

Três regras que o painel não quebra: **não rouba o ponteiro** (`pointer-events: none`, senão estragaria a órbita e o próprio efeito do cursor), **não mexe no DOM à toa** (só escreve o campo que mudou — um painel que mede fluidez não pode atrapalhá-la), e **não inventa**: campo sem dado mostra `—`, porque um HUD que arredonda o que não sabe é pior que HUD nenhum.

Os triângulos vêm de um `WeakMap` chaveado pela própria nuvem (`cloudStats`), e não de um retorno novo em `sampleSurface`. Assim nenhuma assinatura muda para carregar dois inteiros de diagnóstico, e a entrada morre junto com a nuvem quando o LRU a despeja.

---

## 🗺️ Status e próximos passos

**Fase 1 — motor ✅ pronto**
Roda local, sem depender de nenhuma conta ou chave de API.

**Fase 2 — formas do mundo real ✅ pronto**
Catálogo da Poly Pizza plugado como segundo provider. Escreva `dog`, `horse`, `castle`, `guitar`, `skull` — vem modelo 3D de verdade.

> 💬 **Português depende da Fase 3 — em parte.** Os acervos são de língua inglesa, mas nem todos são de autoria inglesa: o Sketchfab tem muito modelo brasileiro, e `cachorro` acha cachorro lá. O que a Fase 3 garante é que o acerto não seja sorte — é a peneira que separa o `Cachorro Caramelo Lowpoly` da `Coleira de Cachorro`, e o roteador que resolve o resto.

Precisa de uma chave gratuita em [poly.pizza/settings/api](https://poly.pizza/settings/api), no arquivo `.env`:

```
POLY_PIZZA_KEY=sua_chave_aqui
```

Sem a chave, o app continua rodando — só a biblioteca local de primitivas responde.

**Fase 3 — entender o que você quis dizer ✅ pronto**

**Fase 4 — deixar tudo isso visível e gostoso de usar ✅ pronto**
HUD, poeira que sente o cursor, amostragem fora da thread principal, e a rodada de acertos de busca descrita acima.

Duas IAs pequenas, resolvendo problemas diferentes:

| | O que faz | Quando roda |
|---|---|---|
| **Roteador** | `"aquele bicho de tromba"` → `elephant`, mais a leitura do pedido | em paralelo com a busca, quando o pré-classificador local diz que o termo sai do vocabulário dos acervos |
| **Peneira** | entre o que a busca achou, o que **é** a coisa | sempre que houver candidato — inclusive um só |

O modelo **não desenha, ele endereça e julga** — por isso o termo mais caro sai por US$ 0,0034 contra ~US$ 0,55 de um text-to-3D.

Contado com o `count_tokens` da própria API (que é grátis), não estimado:

| | Tokens de entrada | Custo | Com US$ 5 |
|---|---|---|---|
| Termo em inglês (só a peneira) | 1.252 | US$ 0,0015 | ~3.400 termos novos |
| Termo em português (peneira → roteador → peneira) | 2.882 | US$ 0,0034 | ~1.470 termos novos |

> 💡 **Prompt caching não ajuda aqui.** O Haiku 4.5 exige 4.096 tokens de prefixo para o cache pegar, e os nossos prompts têm ~900. Abaixo disso ele silenciosamente não cacheia — sem erro, só `cache_creation_input_tokens: 0`. Inflar o prompt até 4k custaria mais do que economizaria.

**Quando o roteador entra mudou, e o custo não.** A regra antiga era "só quando os seis acervos voltam vazios", e o argumento contra o paralelo era que `dog` e `chair` passariam a pagar por uma tradução que ninguém olha. O argumento estava certo — o que faltava era um jeito grátis de reconhecer `dog` e `chair` *antes*. É o que `needsRouting.js` faz (ver [Quando vale acordar a IA](#-quando-vale-acordar-a-ia)): quem cabe no vocabulário dos acervos continua sem pagar nada, e quem não cabe ganha a tradução em paralelo em vez de esperar a busca fracassar primeiro.

Termo repetido custa **zero** em três camadas: memória do processo, CDN (30 dias, só o roteador — a peneira é POST) e `localStorage` do navegador. É o cache que faz a conta fechar: ninguém digita 3.400 palavras diferentes.

E há uma quarta camada, que aprende: um termo que se resolveu **sem** o roteador entra numa lista local e nunca mais o chama (`learned.js`). Na prática, quanto mais a máquina é usada, menos ela gasta.

> ⚠️ **O cache da peneira é versionado junto com o prompt** (`STORAGE_KEY` em `refiner.js`). O que ele guarda é o julgamento de um modelo sob um prompt específico — mudou o prompt, o julgamento velho continua valendo no navegador de quem já usou, e o conserto fica invisível. Mordeu duas vezes em 08/09: apertei o prompt, medi, e vi o resultado errado achando que a correção não tinha pegado. **Ao editar o `SYSTEM` de `api/select.js`, suba o número da chave.** Termo abstrato ("saudade") é guardado como vazio — não tem forma hoje nem vai ter amanhã.

Precisa de uma chave em [console.anthropic.com](https://console.anthropic.com) → *API keys*, no `.env`:

```
ANTHROPIC_API_KEY=sua_chave_aqui
```

Sem ela o `/api/route` e o `/api/select` respondem **501**, os dois se desligam em silêncio e o app funciona exatamente como funcionava antes. Falta de IA não é modo de erro aqui, é modo normal.

---

## 🌍 Publicar

Está hospedado na **Vercel**, ligado ao repositório: todo push na `main` vira deploy sozinho, sem comando nenhum.

| | |
|---|---|
| **Site** | [dustform-mu.vercel.app](https://dustform-mu.vercel.app) |
| **Repo** | [github.com/Nickdevcode/dustform](https://github.com/Nickdevcode/dustform) |
| **Build** | `vite build` → `dist/`, detectado automaticamente |
| **Funções** | os 8 arquivos de `api/` viram serverless, um por rota |

O `vite.config.js` monta esses mesmos arquivos como middleware em desenvolvimento (ver o comentário lá em cima) — então o que roda no seu `localhost:5173` é literalmente o código que está no ar, não um mock que diverge.

As cinco chaves do `.env` precisam existir também no painel, nos três ambientes:

```bash
vercel env add ANTHROPIC_API_KEY production   # e preview, e development
```

> ⚠️ **`.env` em CRLF envenena a chave, e o erro não parece com o que é.** Um `while read` sobre um `.env` salvo no Windows deixa `` no fim de cada valor, e ele viaja junto pro painel. Quatro das cinco APIs engoliram e responderam normal; o Smithsonian devolveu **403** — que lê como *"chave inválida"*, e a chave estava perfeita. A mesma chave, no mesmo instante, funcionava em `curl` da máquina local. Se um provedor sozinho recusar em produção e funcionar local, **suspeite do `` antes de suspeitar da chave**: `tr -d ''` no valor antes do `env add`.

---

## ⚙️ Ajustes rápidos

| O quê | Onde |
|---|---|
| Nº de partículas | `pickParticleCount()` em `src/main.js` |
| Brilho da nuvem | `uOpacity` em `DustField.js` |
| Tamanho do ponto | `pointSize` em `DustField.js` |
| Duração do morph | `field.morphDuration` |
| Cores | `--dust` e `--accent` em `src/styles.css` (e os uniforms de cor) |
| Tamanho da forma na tela | `FIT_RADIUS` em `src/shapes/sampling.js` |
| Resposta ao cursor | `dustform.cursor({ push, lift, raio })` no console, ao vivo; o padrão está em `DustField.js` |
| Quanto o sorteio favorece o topo | `RANK_DECAY` em `ShapeProvider.js` |
| Quando a busca desiste do retardatário | `EARLY_CUT_MS` em `ShapeProvider.js` |
| Quantos candidatos a peneira julga | `MAX_CANDIDATOS` em `refiner.js` |

---

## 🧰 Feito com

Three.js · Vite · JavaScript puro — sem framework de UI, porque a tela é um canvas e um input. Um Web Worker faz a decodificação e a amostragem dos modelos fora da thread que desenha.

Acessibilidade: respeita `prefers-reduced-motion` (reduz a amplitude do movimento sem desligar a nuvem, que é o conteúdo), o campo tem label, e o status é uma `aria-live`.
