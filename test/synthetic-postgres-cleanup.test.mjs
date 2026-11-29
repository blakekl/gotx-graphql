import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFixtureClose } from './synthetic-postgres-cleanup.mjs';

const ownedId = 'a'.repeat(64);
function fixture(overrides = {}) {
  let time = 0;
  const trace = [];
  const options = {
    closeApplication: async () => { trace.push(['app']); },
    endPool: async () => { trace.push(['pool']); },
    getContainerId: () => ownedId,
    stopContainer: (id) => { trace.push(['stop', id]); },
    remainingContainer: (id, timeout) => {
      trace.push(['probe', id, timeout]);
      return '';
    },
    now: () => time,
    sleep: async (ms) => { trace.push(['sleep', ms]); time += ms; },
    ...overrides,
  };
  return {
    close: createFixtureClose(options), trace,
    advance: (ms) => { time += ms; },
  };
}
function contextual(error, phase, cause) {
  assert.match(error.message, new RegExp(phase, 'i'));
  assert.ok(error.message.includes(ownedId));
  if (cause) assert.equal(error.cause, cause);
  return true;
}

void test('close waits for delayed exact-owned removal then becomes idempotent', { timeout: 2000 }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let sleeping;
  const enteredSleep = new Promise((resolve) => { sleeping = resolve; });
  let probes = 0;
  const f = fixture({
    remainingContainer: (id, timeout) => {
      f.trace.push(['probe', id, timeout]);
      return ++probes === 1 ? ownedId : '';
    },
    sleep: async (ms) => {
      f.trace.push(['sleep', ms]);
      sleeping();
      await gate;
      f.advance(ms);
    },
  });
  let settled = false;
  const closing = f.close().finally(() => { settled = true; });
  try {
    // A legacy close settles without ever entering sleep. No wall-clock delay.
    await Promise.race([enteredSleep, closing]);
    assert.equal(settled, false, 'close fulfilled before removal was observed');
    assert.deepEqual(f.trace.map(([phase]) => phase), ['app', 'pool', 'stop', 'probe', 'sleep']);
  } finally {
    release();
    await closing;
  }
  assert.equal(probes, 2);
  for (const [phase, id, timeout] of f.trace) {
    if (phase === 'stop' || phase === 'probe') assert.equal(id, ownedId);
    if (phase === 'probe') assert.ok(Number.isInteger(timeout) && timeout > 0 && timeout <= 5000);
  }
  const completed = [...f.trace];
  await f.close();
  assert.deepEqual(f.trace, completed);
});

void test('never-removed container exhausts finite budget without latching closed', async () => {
  let failStop = false;
  const sentinel = new Error('subsequent stop sentinel');
  const f = fixture({
    stopContainer: () => { if (failStop) throw sentinel; },
    remainingContainer: (id, timeout) => {
      f.trace.push(['probe', id, timeout]);
      f.advance(13);
      return ownedId;
    },
  });
  await assert.rejects(f.close(), (error) => {
    contextual(error, 'removal.*(deadline|timeout|budget)');
    assert.match(error.message, /5000/);
    return true;
  });
  const probes = f.trace.filter(([phase]) => phase === 'probe');
  const sleeps = f.trace.filter(([phase]) => phase === 'sleep');
  assert.ok(probes.length > 1 && probes.length <= 101);
  assert.ok(sleeps.length > 0 && sleeps.length <= 100);
  assert.ok(sleeps.every(([, ms]) => ms > 0 && ms <= 50));
  assert.ok(sleeps.at(-1)[1] < 50, 'last sleep must clip to remaining allowance');
  assert.equal(probes.length, sleeps.length, 'no new probe after final sleep exhausts budget');
  failStop = true;
  await assert.rejects(f.close(), (error) => contextual(error, 'stop', sentinel));
});

for (const mode of ['daemon', 'command timeout']) {
  void test(`probe ${mode} failure rejects with cause and does not latch closed`, async () => {
    const sentinel = new Error(mode);
    let stops = 0;
    const f = fixture({
      stopContainer: () => { stops++; },
      remainingContainer: (id, timeout) => {
        assert.equal(id, ownedId);
        assert.equal(timeout, 5000);
        throw sentinel;
      },
    });
    await assert.rejects(f.close(), (error) => contextual(error, 'removal.*observation', sentinel));
    await assert.rejects(f.close(), (error) => contextual(error, 'removal.*observation', sentinel));
    assert.equal(stops, 2);
  });
}

void test('stop failure rejects with context before any probe and does not latch closed', async () => {
  const sentinel = new Error('stop failed');
  let stops = 0;
  const f = fixture({ stopContainer: () => { stops++; throw sentinel; } });
  await assert.rejects(f.close(), (error) => contextual(error, 'stop', sentinel));
  await assert.rejects(f.close(), (error) => contextual(error, 'stop', sentinel));
  assert.equal(stops, 2);
  assert.equal(f.trace.some(([phase]) => phase === 'probe'), false);
});

void test('immediate absence completes without sleep', async () => {
  const f = fixture();
  await f.close();
  assert.deepEqual(f.trace, [['app'], ['pool'], ['stop', ownedId], ['probe', ownedId, 5000]]);
});

void test('probe returning empty after deadline is not successful removal', async () => {
  const f = fixture({ remainingContainer: () => { f.advance(5001); return ''; } });
  await assert.rejects(f.close(), (error) => contextual(error, 'removal.*(deadline|timeout|budget)'));
});

void test('remaining command timeout accounts for elapsed probe and sleep time', async () => {
  const timeouts = [];
  const f = fixture({ remainingContainer: (id, timeout) => {
    assert.equal(id, ownedId);
    timeouts.push(timeout);
    f.advance(7.2);
    return timeouts.length === 1 ? ownedId : '';
  } });
  await f.close();
  assert.deepEqual(timeouts, [5000, 4942]);
});

void test('budget exhausted before first observation issues no probe', async () => {
  let calls = 0;
  const f = fixture({ now: () => calls++ === 0 ? 0 : 5000 });
  await assert.rejects(f.close(), (error) => contextual(error, 'removal.*(deadline|timeout|budget)'));
  assert.equal(f.trace.some(([phase]) => phase === 'probe'), false);
});

void test('no acquired container performs no Docker calls and closes idempotently', async () => {
  const f = fixture({ getContainerId: () => undefined });
  await f.close();
  await f.close();
  assert.deepEqual(f.trace, [['app'], ['pool']]);
});

for (const phase of ['app', 'pool']) {
  void test(`${phase} close failure preserves finally cleanup and original error`, async () => {
    const sentinel = new Error(`${phase} close failed`);
    const f = fixture({
      [phase === 'app' ? 'closeApplication' : 'endPool']: async () => {
        f.trace.push([phase]);
        throw sentinel;
      },
    });
    await assert.rejects(f.close(), (error) => error === sentinel);
    assert.deepEqual(f.trace.map(([entry]) => entry), ['app', 'pool', 'stop', 'probe']);
    const completed = [...f.trace];
    await f.close();
    assert.deepEqual(f.trace, completed);
  });
}
