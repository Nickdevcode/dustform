/**
 * Gera `src/shapes/catalog-words.js` a partir do índice do Objaverse.
 *
 * Roda no fim de `npm run build:index`, para que o vocabulário do cliente
 * nunca fique defasado em relação ao índice do servidor. Também roda sozinho
 * (`node scripts/build-catalog-words.mjs`) quando o índice não mudou.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = join(ROOT, 'api', 'data', 'objaverse-index.json');
const OUT = join(ROOT, 'src', 'shapes', 'catalog-words.js');

const CABECALHO = `/**
 * O vocabulário que os acervos já entendem — gerado, nunca escrito à mão.
 *
 * São as palavras das categorias LVIS do índice do Objaverse
 * (api/data/objaverse-index.json), que é o vocabulário mais curado do
 * projeto: substantivos concretos, em inglês, de coisas que existem em
 * catálogo de modelo 3D.
 *
 * Serve a UMA pergunta, em needsRouting.js: vale gastar IA neste termo? Se
 * toda palavra do pedido está aqui, a resposta é não — a busca crua resolve
 * de graça. Se alguma não está, o pedido saiu do vocabulário dos acervos
 * (outro idioma, gíria, rodeio, nome técnico) e é aí que o roteador ganha o
 * que custa.
 *
 * REGENERE com \`npm run build:index\` (ou \`node scripts/build-catalog-words.mjs\`).
 * Editar à mão é perder a edição na próxima regeração.
 */

export const CATALOG_WORDS = new Set([`;

export async function buildCatalogWords() {
  const index = JSON.parse(await readFile(INDEX, 'utf8'));

  const palavras = new Set();
  for (const categoria of Object.keys(index)) {
    for (const palavra of categoria.split(/[^a-z0-9]+/)) {
      if (palavra.length > 2) palavras.add(palavra);
    }
  }

  const lista = [...palavras].sort();

  // Empacota várias por linha: 1.146 strings uma por linha dariam um arquivo
  // ilegível, e o bundler colapsa isso de qualquer jeito.
  const linhas = [];
  let atual = '';
  for (const palavra of lista) {
    const item = `${JSON.stringify(palavra)},`;
    if (atual && `${atual} ${item}`.length > 92) {
      linhas.push(`  ${atual}`);
      atual = '';
    }
    atual = atual ? `${atual} ${item}` : item;
  }
  if (atual) linhas.push(`  ${atual}`);

  await writeFile(OUT, `${CABECALHO}\n${linhas.join('\n')}\n]);\n`);
  return lista.length;
}

// Executado direto (não importado): gera e reporta.
if (process.argv[1] && process.argv[1].endsWith('build-catalog-words.mjs')) {
  const total = await buildCatalogWords();
  console.log(`vocabulário: ${total} palavras -> src/shapes/catalog-words.js`);
}
