import { samplePointsFromUrl } from './sampleWorker.js';

/**
 * Objaverse (Allen Institute for AI): 1151 categorias curadas.
 *
 * Complementa a Poly Pizza em vez de substituí-la. O vocabulário aqui vem do
 * LVIS — objetos do cotidiano, com muitas variações cada (dezenas de
 * cadeiras, dezenas de cachorros) — e não cobre coisas como castelo ou
 * dragão, que a Poly Pizza tem. Consultar os dois e sortear entre eles é o
 * que dá alcance e variedade ao mesmo tempo.
 */

/** @type {import('./ShapeProvider.js').Provider} */
export const objaverseProvider = {
  name: 'objaverse',

  async search(query, signal) {
    const response = await fetch(`/api/objaverse?q=${encodeURIComponent(query)}`, { signal });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`busca falhou (${response.status})`);

    const { results, category } = await response.json();
    return (results ?? []).map((model) => ({
      key: `objaverse:${model.id}`,
      source: 'objaverse',
      label: model.title,
      // A categoria LVIS é curada; o título aqui é o que o autor digitou, e
      // com frequência é "My model", "439 新加坡貓" ou um código interno.
      // Sem este campo o selecionador descartaria cachorros de verdade por
      // não reconhecer o nome.
      context: category,
      credit: model.attribution,
      payload: { url: model.download },
    }));
  },

  load(candidate, count) {
    return samplePointsFromUrl({ url: candidate.payload.url }, count);
  },
};
