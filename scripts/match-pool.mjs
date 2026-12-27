/** Joue des lots de parties sur plusieurs cœurs. Ce fichier est aussi le code de chaque *worker*. */
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { playMatch } from '../src/ai/match.ts';

export const DEFAULT_WORKERS = Math.max(1, availableParallelism() - 1);

if (!isMainThread) {
  parentPort.on('message', (job) => parentPort.postMessage(job.map((o) => playMatch({ ...workerData, ...o }))));
}

/**
 * Distribue les lots aux processus libres jusqu'à épuisement.
 * `shared` : options communes à toutes les parties. L'ordre des résultats dépend des cœurs.
 */
export async function runJobs(jobs, { shared = {}, workers = DEFAULT_WORKERS } = {}) {
  const total = jobs.reduce((sum, job) => sum + job.length, 0);
  const results = [];
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: shared });
      const next = () => {
        const job = queue.shift();
        if (job) worker.postMessage(job);
        else worker.terminate().then(resolve, reject);
      };
      worker.on('error', reject);
      worker.on('message', (batch) => {
        results.push(...batch);
        if (process.stderr.isTTY) process.stderr.write(`\r${results.length}/${total}`);
        next();
      });
      next();
    })),
  );
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  return results;
}
