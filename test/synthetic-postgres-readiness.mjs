import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';

// Startup only: normal fixture/application queries must retain their own errors.
// The pool's connection timeout bounds acquisition; query_timeout also bounds a
// connected server that accepts startup but never returns the SQL probe.
export async function waitForSqlReady(pool, {
  budgetMs = 15000,
  now = () => performance.now(),
  sleep = setTimeout,
} = {}) {
  const deadline = now() + budgetMs;
  let attempts = 0;
  let cause;
  const expired = () => new Error(
    `SQL readiness deadline exhausted (${budgetMs}ms budget, ${attempts} attempts)`,
    { cause },
  );
  for (;;) {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) throw expired();
    attempts++;
    let ready = false;
    try {
      await pool.query({
        text: 'SELECT 1',
        query_timeout: Math.min(1000, remaining),
      });
      ready = true;
    } catch (error) {
      cause = error;
    }
    if (now() >= deadline) throw expired();
    if (ready) return;
    const delay = Math.min(100, deadline - now());
    if (delay <= 0) throw expired();
    await sleep(delay);
  }
}
