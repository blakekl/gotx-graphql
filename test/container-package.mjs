import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { it } from 'node:test';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';

const base =
  'node@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0';
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();

// Every invocation builds from scratch and owns all its names/IDs. No shared output,
// service, network, volume or checkout dependencies are modified by the build.
void it(
  'runs a clean non-root read-only package through query, restart and rollback',
  { timeout: 480000 },
  async () => {
    const name = `gotx-06-${randomUUID()}`;
    const image = `${name}:candidate`;
    const rollback = `${name}:rollback`;
    let context;
    let network;
    let container;
    let previous;
    let composeEnvironment;
    const errors = [];
    const compose = (...args) =>
      execFileSync(
        'docker',
        [
          'compose',
          '--env-file',
          '/dev/null',
          '-f',
          'compose.yaml',
          '-p',
          name,
          ...args,
        ],
        {
          encoding: 'utf8',
          timeout: 30000,
          env: composeEnvironment,
        },
      ).trim();
    try {
      assert.equal(
        docker(
          'image',
          'inspect',
          base,
          '--format',
          '{{.Os}}/{{.Architecture}}',
        ),
        'linux/arm64',
      );
      execFileSync(
        'docker',
        [
          'build',
          '--pull=false',
          '--no-cache',
          '--platform=linux/arm64',
          '-t',
          image,
          '.',
        ],
        {
          stdio: 'inherit',
          timeout: 300000,
          env: { ...process.env, DOCKER_BUILDKIT: '0' },
        },
      );
      assert.equal(
        docker('image', 'inspect', image, '--format', '{{.Config.User}}'),
        'node',
      );
      const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
      const excluded = Object.entries(lock.packages)
        .filter(([path, entry]) => path && entry.dev === true)
        .map(([path]) => path);
      // Assert actual contents, not merely npm's dependency classification.
      const inspect = `const fs=require('node:fs'); const assert=require('node:assert/strict');
      assert.notEqual(process.getuid(),0);
      assert.deepEqual(fs.readdirSync('/app').sort(),['dist','node_modules','package.json']);
      for(const path of ${JSON.stringify(excluded)}) assert.equal(fs.existsSync('/app/'+path),false,path);
      assert.throws(()=>fs.writeFileSync('/app/probe','x'),{code:'EROFS'});
      console.log('non-root; read-only; no source/test/private files or dev-only lock entries');`;
      console.log(
        docker(
          'run',
          '--rm',
          '--pull=never',
          '--read-only',
          '--network=none',
          image,
          'node',
          '-e',
          inspect,
        ),
      );

      context = await startTestContext();
      await context.pool.query(`
      INSERT INTO games(id,title_world,screenscraper_id) VALUES (1,'Synthetic winner',9007199254740993),(2,'Hidden nomination',NULL);
      INSERT INTO themes(id,title,creation_date,nomination_type) VALUES (1,'Published','2026-01-01','gotm'),(2,'Unpublished','2026-02-01','gotm');
      INSERT INTO nominations(id,nomination_type,winner,game_id,theme_id) VALUES (1,'gotm',true,1,1),(2,'gotm',false,2,2);
    `);
      network = docker('network', 'create', name);
      docker(
        'network',
        'connect',
        '--alias',
        'synthetic-db',
        network,
        context.containerId,
      );
      docker('tag', image, rollback);
      const start = (tag) =>
        docker(
          'run',
          '--detach',
          '--rm',
          '--pull=never',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--network',
          network,
          '--name',
          `${name}-api`,
          '--label',
          `api-contract-run=${process.env.API_TEST_RUN ?? name}`,
          '-p',
          '127.0.0.1::4000',
          '-e',
          'DB_HOST=synthetic-db',
          '-e',
          'DB_PORT=5432',
          '-e',
          'DB_USER=api_reader',
          '-e',
          'DB_PASSWORD=synthetic-trust-only',
          '-e',
          'DB_NAME=api_test',
          '-e',
          'DB_TLS_MODE=disabled',
          tag,
        );
      const endpoint = (id) => {
        const binding = docker('port', id, '4000/tcp');
        assert.match(binding, /^127\.0\.0\.1:\d+$/);
        return `http://${binding}`;
      };
      const get = (url, options = {}) =>
        fetch(url, { ...options, signal: AbortSignal.timeout(2000) });
      const check = async (id) => {
        const url = endpoint(id);
        let ready = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          try {
            const response = await get(`${url}/health/ready`);
            if (response.status === 200) {
              assert.deepEqual(await response.json(), { status: 'ok' });
              ready = true;
              break;
            }
          } catch {
            /* bounded startup wait, never retry a Docker refusal */
          }
          await setTimeout(100);
        }
        assert.ok(ready, 'real artifact becomes DB-ready');
        assert.deepEqual(await (await get(`${url}/health/live`)).json(), {
          status: 'ok',
        });
        const query = async (query) => {
          const response = await get(`${url}/graphql`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query }),
          });
          return { status: response.status, body: await response.json() };
        };
        assert.deepEqual(
          await query(
            '{ healthCheck game(id:1) { title screenscraperId } themesWithStatus { id } }',
          ),
          {
            status: 200,
            body: {
              data: {
                healthCheck: 'ok',
                game: {
                  title: 'Synthetic winner',
                  screenscraperId: '9007199254740993',
                },
                themesWithStatus: [{ id: 1 }],
              },
            },
          },
        );
        const introspection = await query(
          '{ __schema { queryType { name } } }',
        );
        assert.ok(
          introspection.body.errors?.length,
          'production introspection denied',
        );
        const privateField = await query('{ user(id:1) { discordId } }');
        assert.ok(
          privateField.body.errors?.length,
          'private member field denied',
        );
        const html = await get(`${url}/graphql`, {
          headers: { accept: 'text/html' },
        });
        assert.notEqual(
          html.headers.get('content-type')?.split(';')[0],
          'text/html',
          'no production IDE',
        );
        assert.match(docker('logs', id), /Service listening/);
        console.log(
          'artifact healthy: exact ID/publication query, privacy, no introspection or IDE',
        );
      };
      container = start(image);
      await check(container);
      docker('restart', container);
      await check(container);
      // A previous immutable image is an alias of this validated build, not proof of
      // compatibility with an unknown older release or a database/schema rollback.
      previous = container;
      docker('stop', container);
      container = undefined;
      assert.equal(remainingContainer(previous), '');
      composeEnvironment = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        API_IMAGE: rollback,
        API_PRIVATE_NETWORK: name,
        API_BIND_PORT: '0',
        DB_HOST: 'synthetic-db',
        DB_PORT: '5432',
        DB_USER: 'api_reader',
        DB_PASSWORD: 'synthetic-trust-only',
        DB_NAME: 'api_test',
        DB_TLS_MODE: 'disabled',
      };
      compose('up', '-d', '--pull', 'never', '--no-build');
      container = compose('ps', '-q', 'api');
      assert.ok(container, 'standalone Compose created the rollback API');
      await check(container);
      console.log(
        'restart and standalone Compose immutable-image rollback rehearsal passed (same bytes)',
      );
    } catch (error) {
      errors.push(error);
    } finally {
      const clean = async (operation) => {
        try {
          await operation();
        } catch (error) {
          errors.push(error);
        }
      };
      if (composeEnvironment)
        await clean(() => compose('down', '--timeout', '10'));
      if (container)
        await clean(() => {
          if (remainingContainer(container)) docker('stop', container);
          assert.equal(remainingContainer(container), '');
        });
      if (context)
        await clean(async () => {
          await context.close();
          assert.equal(remainingContainer(context.containerId), '');
        });
      if (network)
        await clean(() => {
          docker('network', 'rm', network);
          assert.equal(
            docker(
              'network',
              'ls',
              '--filter',
              `id=${network}`,
              '--format',
              '{{.ID}}',
            ),
            '',
          );
        });
      // Remove only this invocation's tags, never prune shared image/cache state.
      for (const tag of [rollback, image])
        await clean(() => {
          if (docker('image', 'ls', '-q', tag)) docker('image', 'rm', tag);
          assert.equal(docker('image', 'ls', '-q', tag), '');
        });
      if (!errors.length)
        console.log(
          'all exact owned containers, network and image tags absent',
        );
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        'Packaging verification or owned resource cleanup failed',
      );
  },
);
