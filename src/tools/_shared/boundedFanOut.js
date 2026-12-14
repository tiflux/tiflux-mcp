/**
 * boundedFanOut.js — fan-out com concorrencia limitada e prazo.
 *
 * `mapWithDeadline(items, fn, { concurrency, deadlineMs, startedAt })` roda `fn(item, index)`
 * com no maximo `concurrency` chamadas em voo. Item que ainda nao comecou quando o prazo
 * (`startedAt + deadlineMs`) passa nao comeca: vai para `pending`, para o chamador dizer
 * ao usuario o que ficou de fora (ex.: "Não lidos: #a, #b"). Item ja em voo termina.
 *
 * Um erro (throw) em um item nao derruba o lote: vira `{ ok: false, error }` no resultado.
 * `shouldStop()` opcional: quando devolve true, os itens que ainda nao comecaram vao para
 * `pending` (ex.: parar de consultar ao receber 429, sem esgotar a cota da organizacao).
 * Sem retry proprio: o HttpClient ja retenta 429 (e 5xx em GET).
 *
 * Criado na spec 2026-12-14-conversas-em-lote-contagem-por-catalogo-ramal-recurso-ticket
 * (get_tickets_conversations e group_by de catalogo). Os fan-outs antigos dos slices
 * nao foram migrados.
 */

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_DEADLINE_MS = 40000;

/**
 * @param {Array} items
 * @param {(item: any, index: number) => Promise<any>} fn
 * @param {object} [opts]
 * @param {number} [opts.concurrency=4]
 * @param {number} [opts.deadlineMs=40000]
 * @param {number} [opts.startedAt=Date.now()] - inicio do relogio (o chamador pode contar o tempo ja gasto)
 * @param {() => number} [opts.now=Date.now] - relogio (injetavel em teste)
 * @param {() => boolean} [opts.shouldStop] - interrompe o lote: o que nao comecou vira `pending`
 * @returns {Promise<{ results: Array<{ item: any, ok: boolean, value?: any, error?: Error }>, pending: Array }>}
 *   `results` na ordem dos itens (so os que comecaram); `pending` na ordem dos itens
 */
async function mapWithDeadline(items, fn, { concurrency = DEFAULT_CONCURRENCY, deadlineMs = DEFAULT_DEADLINE_MS, startedAt, now = Date.now, shouldStop } = {}) {
  const list = Array.isArray(items) ? items : [];
  const start = typeof startedAt === 'number' ? startedAt : now();
  const deadline = start + deadlineMs;
  const slots = new Array(list.length);
  let next = 0;

  async function worker() {
    while (next < list.length) {
      const index = next++;
      if (now() >= deadline || (shouldStop && shouldStop())) {
        slots[index] = { pending: true };
        continue;
      }
      const item = list[index];
      try {
        slots[index] = { item, ok: true, value: await fn(item, index) };
      } catch (error) {
        slots[index] = { item, ok: false, error };
      }
    }
  }

  const workers = Math.max(1, Math.min(concurrency, list.length));
  await Promise.all(Array.from({ length: workers }, worker));

  const results = [];
  const pending = [];
  slots.forEach((slot, index) => {
    if (slot.pending) pending.push(list[index]);
    else results.push(slot);
  });
  return { results, pending };
}

module.exports = { mapWithDeadline, DEFAULT_CONCURRENCY, DEFAULT_DEADLINE_MS };
