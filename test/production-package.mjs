import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';

void it('generates the production schema in memory without writing a source directory', async () => {
  const original = process.cwd();
  const directory = await mkdtemp(join(tmpdir(), 'production-schema-'));
  let context;
  try {
    process.chdir(directory);
    context = await startTestContext({
      configuration: { NODE_ENV: 'production', API_DEVELOPMENT_TOOLS: 'false' },
    });
    assert.deepEqual(await context.request('{ healthCheck }'), {
      status: 200,
      data: { healthCheck: 'ok' },
    });
    assert.deepEqual(
      await readdir(directory),
      [],
      'production must not write schema files',
    );
  } finally {
    process.chdir(original);
    await context?.close();
    if (context) assert.equal(remainingContainer(context.containerId), '');
    await rm(directory, { recursive: true, force: true });
  }
});
