/**
 * Gera o índice do Objaverse usado por api/objaverse.js.
 *
 * Roda na mão (`npm run build:index`) e o resultado é versionado. Não roda em
 * build nem em request: as fontes somam ~600 MB e o cruzamento leva minutos —
 * trabalho de preparação, não de tempo de execução.
 *
 * Cruza três fontes do dataset allenai/objaverse:
 *   lvis-annotations.json.gz  categoria -> [uid]        (924 KB)
 *   object-paths.json.gz      uid -> caminho do .glb    (19.8 MB)
 *   metadata/*.json.gz        uid -> nome, licença, autor (160 × 3.6 MB)
 *
 * Os metadados são a parte cara do download, e são obrigatórios: sem eles não
 * há como creditar o autor, e a maioria dos objetos é CC-BY — crédito é
 * exigência da licença, não cortesia.
 *
 * Saída: api/data/objaverse-index.json
 */

import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.index-tmp');
const OUT = join(ROOT, 'api', 'data', 'objaverse-index.json');
const BASE = 'https://huggingface.co/datasets/allenai/objaverse/resolve/main';

/**
 * Quantos modelos guardar por categoria.
 *
 * Isto é o orçamento de VARIEDADE: é quantos cachorros diferentes podem
 * aparecer quando você pede "dog" várias vezes. Dezesseis dá sensação de
 * acervo sem estourar o tamanho do arquivo que viaja junto da função.
 */
const PER_CATEGORY = 16;
const SHARDS = 160;

async function fetchGz(name, quiet = false) {
  const res = await fetch(`${BASE}/${name}.gz`);
  if (!res.ok) throw new Error(`${name} -> HTTP ${res.status}`);
  const target = join(TMP, name.replace(/\//g, '_'));
  await pipeline(Readable.fromWeb(res.body), createGunzip(), createWriteStream(target));
  const data = JSON.parse(await readFile(target, 'utf8'));
  await rm(target, { force: true });
  if (!quiet) console.log(`  ${name} ok`);
  return data;
}

async function main() {
  await mkdir(TMP, { recursive: true });
  await mkdir(dirname(OUT), { recursive: true });

  console.log('1/3 baixando anotações e caminhos');
  const lvis = await fetchGz('lvis-annotations.json');
  const paths = await fetchGz('object-paths.json');

  // Seleciona primeiro, baixa metadados depois: só precisamos dos ~17 mil
  // escolhidos, não dos 800 mil.
  const wanted = new Map(); // uid -> { category, shardPath }
  for (const [rawCategory, uids] of Object.entries(lvis)) {
    const category = normalizeCategory(rawCategory);
    let taken = 0;
    for (const uid of uids) {
      if (taken >= PER_CATEGORY) break;
      const path = paths[uid];
      if (!path) continue;
      wanted.set(uid, { category, path: path.replace(/^glbs\//, '').replace(/\.glb$/, '') });
      taken++;
    }
  }
  console.log(`  selecionados ${wanted.size.toLocaleString()} modelos`);

  console.log(`2/3 baixando ${SHARDS} shards de metadados (~576 MB, demora)`);
  const meta = new Map();
  for (let i = 0; i < SHARDS; i++) {
    const name = `metadata/000-${String(i).padStart(3, '0')}.json`;
    try {
      const shard = await fetchGz(name, true);
      for (const [uid, info] of Object.entries(shard)) {
        if (!wanted.has(uid)) continue;
        meta.set(uid, {
          name: info.name ?? null,
          license: info.license ?? null,
          author: info.user?.displayName ?? info.user?.username ?? null,
          authorUrl: info.user?.profileUrl ?? null,
          viewerUrl: info.viewerUrl ?? null,
        });
      }
    } catch (error) {
      console.warn(`  aviso: ${name} falhou (${error.message}) — seguindo`);
    }
    if ((i + 1) % 20 === 0) {
      console.log(`  ${i + 1}/${SHARDS} shards | ${meta.size.toLocaleString()} com metadados`);
    }
  }

  console.log('3/3 montando o índice');
  const index = {};
  let kept = 0;
  let semMetadado = 0;

  for (const [uid, { category, path }] of wanted) {
    const info = meta.get(uid);
    // Sem autor e licença não dá para creditar — e sem crédito não podemos
    // usar o modelo. Descartar é a única saída correta aqui.
    if (!info?.author || !info?.license) { semMetadado++; continue; }

    (index[category] ??= []).push({
      p: path,
      n: info.name,
      a: info.author,
      u: info.authorUrl,
      l: info.license,
      v: info.viewerUrl,
    });
    kept++;
  }

  await writeFile(OUT, JSON.stringify(index));
  await rm(TMP, { recursive: true, force: true });

  const kb = (JSON.stringify(index).length / 1024).toFixed(0);
  console.log('');
  console.log(`categorias:  ${Object.keys(index).length}`);
  console.log(`modelos:     ${kept.toLocaleString()}`);
  console.log(`descartados por falta de metadado: ${semMetadado.toLocaleString()}`);
  console.log(`arquivo:     ${kb} KB -> api/data/objaverse-index.json`);
}

/**
 * Nomes do LVIS vêm de um vocabulário de detecção de objetos, não de busca:
 * "car_(automobile)", "arctic_(type_of_shoe)". Viram texto pesquisável.
 */
function normalizeCategory(name) {
  return name
    .replace(/\(.*?\)/g, '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

main().catch((error) => {
  console.error('falhou:', error);
  process.exit(1);
});
