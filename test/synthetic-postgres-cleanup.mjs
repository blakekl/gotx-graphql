import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';

const removalBudgetMs = 5000;

// Test-fixture resource ordering shared by real and deterministic cleanup tests.
export function createFixtureClose({
  closeApplication,
  endPool,
  getContainerId,
  stopContainer,
  remainingContainer,
  now = () => performance.now(),
  sleep = setTimeout,
}) {
  let closed = false;
  const removeContainer = async (containerId) => {
    try {
      await stopContainer(containerId);
    } catch (cause) {
      throw new Error(`Failed to stop owned fixture container ${containerId}`, { cause });
    }
    const deadline = now() + removalBudgetMs;
    const deadlineError = () => new Error(
      `Owned fixture container ${containerId} removal deadline exhausted (${removalBudgetMs}ms budget)`,
    );
    for (;;) {
      const remaining = Math.floor(deadline - now());
      // Never pass zero (unbounded for execFileSync), or start after expiry.
      if (remaining <= 0) throw deadlineError();
      let present;
      try {
        present = await remainingContainer(containerId, remaining);
      } catch (cause) {
        throw new Error(`Removal observation failed for owned fixture container ${containerId}`, { cause });
      }
      if (now() >= deadline) throw deadlineError();
      if (!present) break;
      const sleepMs = Math.min(50, deadline - now());
      if (sleepMs <= 0) throw deadlineError();
      await sleep(sleepMs);
    }
  };
  return async () => {
    if (closed) return;
    try {
      await closeApplication();
    } finally {
      try {
        await endPool();
      } finally {
        const containerId = getContainerId();
        if (containerId) await removeContainer(containerId);
        closed = true;
      }
    }
  };
}
