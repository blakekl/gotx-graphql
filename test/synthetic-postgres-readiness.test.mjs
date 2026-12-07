import assert from 'node:assert/strict';
import { it } from 'node:test';

// Opt-in pre-edit compatibility evidence; normal discovery uses the real helper.
const { waitForSqlReady } = await import(
  process.env.FIXTURE_READINESS_BASELINE ?? './synthetic-postgres-readiness.mjs'
);

function scenario({ readyAt = 0, duration = 0, budgetMs = 15000 } = {}) {
  let clock = 0;
  let attempts = 0;
  const failure = Object.assign(new Error('synthetic connection reset'), {
    code: 'ECONNRESET',
  });
  const queries = [];
  const pool = {
    async query(query) {
      queries.push(query);
      attempts++;
      clock += duration;
      if (clock < readyAt) throw failure;
      return { rows: [{ '?column?': 1 }] };
    },
  };
  return {
    failure,
    queries,
    get clock() { return clock; },
    get attempts() { return attempts; },
    run: () => waitForSqlReady(pool, {
      budgetMs,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    }),
  };
}

void it('accepts immediate SQL readiness without a retry delay', async () => {
  const fixture = scenario();
  await fixture.run();
  assert.equal(fixture.attempts, 1);
  assert.equal(fixture.clock, 0);
});

void it('allows eventual SQL readiness beyond fifty fast connection failures within the deadline', async () => {
  const fixture = scenario({ readyAt: 6000 });
  await fixture.run();
  assert.equal(fixture.attempts, 61);
  assert.equal(fixture.clock, 6000);
});

void it('reports exhausted startup budget with the exact final driver cause', async () => {
  const fixture = scenario({ readyAt: Infinity, budgetMs: 250 });
  await assert.rejects(fixture.run(), (error) => {
    assert.match(error.message, /SQL readiness deadline exhausted.*250ms.*3 attempts/);
    assert.equal(error.cause, fixture.failure);
    return true;
  });
  assert.equal(fixture.clock, 250);
  assert.equal(fixture.attempts, 3);
});

void it('does not admit a successful SQL result returned after the deadline', async () => {
  const fixture = scenario({ duration: 300, budgetMs: 250 });
  await assert.rejects(fixture.run(), /SQL readiness deadline exhausted/);
  assert.equal(fixture.attempts, 1);
});

void it('does not restart the startup allowance after slow failures', async () => {
  const fixture = scenario({ readyAt: Infinity, duration: 200, budgetMs: 500 });
  await assert.rejects(fixture.run(), (error) => error.cause === fixture.failure);
  assert.equal(fixture.attempts, 2);
  assert.equal(fixture.clock, 500);
});

void it('bounds startup SQL reads without changing subsequent fixture queries', async () => {
  const fixture = scenario({ budgetMs: 250 });
  await fixture.run();
  assert.deepEqual(fixture.queries, [{ text: 'SELECT 1', query_timeout: 250 }]);
});
