import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { it } from 'node:test';
import { execFileSync } from 'node:child_process';

void it('defines a source-free non-root production package with an allowlisted context', async () => {
  const dockerfile = await readFile('Dockerfile', 'utf8').catch(() => '');
  assert.match(
    dockerfile,
    /USER node/,
    'production artifact must run as non-root',
  );
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
  assert.match(dockerfile, /COPY --from=build .*dist/);
  const ignore = await readFile('.dockerignore', 'utf8');
  assert.equal(ignore.split('\n')[0], '**');
  assert.ok(!ignore.includes('!.env'));
});

void it('uses the same supported Node 24 runtime for development, CI and packaging', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(manifest.engines?.node, '>=24.15.0 <25');
  assert.equal((await readFile('.nvmrc', 'utf8')).trim(), '24.21.0');
  assert.match(
    await readFile('.github/workflows/contracts.yml', 'utf8'),
    /node-version-file: .nvmrc/,
  );
});

void it('configures only the API with external credentials and a private admin network', async () => {
  const compose = await readFile('compose.yaml', 'utf8').catch(() => '');
  assert.match(
    compose,
    /read_only: true/,
    'Compose must enforce source-free read-only runtime',
  );
  const config = JSON.parse(
    execFileSync(
      'docker',
      [
        'compose',
        '--env-file',
        '/dev/null',
        '-f',
        'compose.yaml',
        'config',
        '--format',
        'json',
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          API_IMAGE: 'synthetic:immutable',
          API_PRIVATE_NETWORK: 'synthetic-private',
          DB_HOST: 'synthetic-db',
          DB_PORT: '5432',
          DB_USER: 'api_reader',
          DB_PASSWORD: 'synthetic-only',
          DB_NAME: 'api_test',
          DB_TLS_MODE: 'disabled',
        },
      },
    ),
  );
  assert.deepEqual(Object.keys(config.services), ['api']);
  assert.equal(config.services.api.image, 'synthetic:immutable');
  assert.equal(config.services.api.read_only, true);
  assert.equal(config.services.api.ports[0].host_ip, '127.0.0.1');
  assert.equal(config.services.api.environment.NODE_ENV, 'production');
  assert.equal(config.services.api.volumes, undefined);
  assert.equal(config.networks.private.external, true);
  assert.equal(config.networks.private.name, 'synthetic-private');
});
