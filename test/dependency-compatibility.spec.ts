import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { it } from 'vitest';
import { mergeIncrementalResult } from '@graphql-tools/utils';

const require = createRequire(import.meta.url);
const mauRequire = createRequire(require.resolve('@nestjs/mau/package.json'));

it('locks the corrected advisory paths without replacing their parent families', () => {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  for (const [name, version] of Object.entries({
    '@graphql-tools/utils': '12.1.0',
    ws: '8.23.0',
    minimatch: '11.0.8',
    inquirer: '8.2.7',
    undici: '6.29.1',
    '@nestjs/mau': '0.2.9',
    '@nestjs/cli': '12.0.13',
    '@nestjs/graphql': '14.2.1',
  })) {
    assert.equal(packages[`node_modules/${name}`].version, version, name);
  }
  assert.equal(packages['node_modules/tmp'], undefined);
  assert.equal(packages['node_modules/external-editor'], undefined);
});

it('preserves incremental GraphQL object and streamed item merging', () => {
  const executionResult = { data: { game: { id: '1' }, titles: ['First'] } };
  mergeIncrementalResult({
    executionResult,
    incrementalResult: { path: ['game'], data: { title: 'Synthetic' } },
  });
  mergeIncrementalResult({
    executionResult,
    incrementalResult: { path: ['titles', 1], items: ['Second', 'Third'] },
  });
  assert.deepEqual(executionResult, {
    data: {
      game: { id: '1', title: 'Synthetic' },
      titles: ['First', 'Second', 'Third'],
    },
  });
});

it('preserves the CommonJS prompt module used by Mau without interactive input', async () => {
  const inquirer = mauRequire('inquirer');
  const prompt = inquirer.createPromptModule();
  assert.deepEqual(await prompt([]), {});
  assert.equal(typeof prompt.registerPrompt, 'function');
});

it('preserves Undici request and JSON response handling without network access', async () => {
  const { MockAgent, request } = mauRequire('undici');
  const dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  try {
    dispatcher
      .get('https://synthetic.invalid')
      .intercept({
        path: '/compatibility',
        method: 'POST',
        body: '{"synthetic":true}',
      })
      .reply(200, { status: 'ok' });
    const response = await request('https://synthetic.invalid/compatibility', {
      method: 'POST',
      body: JSON.stringify({ synthetic: true }),
      dispatcher,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(await response.body.json(), { status: 'ok' });
    dispatcher.assertNoPendingInterceptors();
  } finally {
    await dispatcher.close();
  }
});
