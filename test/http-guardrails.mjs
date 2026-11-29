import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';

const post = (payload, headers = {}) => ({
  method: 'POST',
  url: '/graphql',
  payload,
  headers,
});
void describe('HTTP request guardrails', () => {
  let context;
  let sql = 0;
  before(async () => {
    context = await startTestContext({
      configuration: {
        API_CORS_ORIGINS: 'https://dashboard.example',
        API_RATE_LIMIT: '10000',
      },
    });
    const original = context.database.query.bind(context.database);
    context.database.query = (...args) => {
      sql++;
      return original(...args);
    };
  });
  after(async () => {
    await context.close();
    assert.equal(remainingContainer(context.containerId), '');
  });
  void it('allows exact configured origins only and narrow preflight', async () => {
    for (const origin of [
      undefined,
      'https://dashboard.example',
      'https://dashboard.example.evil',
      'null',
    ]) {
      const response = await context.app.inject(
        post({ query: '{ healthCheck }' }, origin ? { origin } : {}),
      );
      assert.equal(response.statusCode, 200);
      assert.equal(
        response.headers['access-control-allow-origin'],
        origin === 'https://dashboard.example' ? origin : undefined,
      );
      assert.equal(
        response.headers['access-control-allow-credentials'],
        undefined,
      );
    }
    const preflight = await context.app.inject({
      method: 'OPTIONS',
      url: '/graphql',
      headers: {
        origin: 'https://dashboard.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    assert.equal(preflight.statusCode, 204);
    assert.equal(
      preflight.headers['access-control-allow-origin'],
      'https://dashboard.example',
    );
    assert.deepEqual(
      preflight.headers['access-control-allow-methods']
        .split(',')
        .map((method) => method.trim()),
      ['GET', 'POST', 'OPTIONS'],
    );
    assert.equal(
      preflight.headers['access-control-allow-headers'],
      'content-type',
    );
  });
  void it('sanitizes parser, validation, coercion, domain and unexpected database errors', async () => {
    const cases = [
      [
        '{ ATTACKER_SECRET',
        {},
        'GRAPHQL_PARSE_FAILED',
        'Invalid GraphQL syntax.',
      ],
      [
        '{ ATTACKER_SECRET }',
        {},
        'GRAPHQL_VALIDATION_FAILED',
        'Invalid GraphQL request.',
      ],
      [
        'query($id:Int!){game(id:$id){id}}',
        { id: 'ATTACKER_SECRET' },
        'BAD_USER_INPUT',
        'Invalid query arguments.',
      ],
      [
        '{ game(id:0){id} }',
        {},
        'BAD_USER_INPUT',
        'ID must be a positive 32-bit integer.',
      ],
    ];
    for (const [query, variables, code, message] of cases) {
      const before = sql;
      const response = await context.request(query, variables);
      assert.equal(sql, before);
      assert.deepEqual(
        response.errors.map((e) => ({
          message: e.message,
          extensions: e.extensions,
        })),
        [{ message, extensions: { code } }],
      );
      assert.doesNotMatch(
        JSON.stringify(response),
        /ATTACKER_SECRET|stacktrace|locations|SELECT|postgres/,
      );
    }
    const original = context.database.query;
    context.database.query = () => original('SELECT 1/0');
    try {
      const failed = await context.request('{ game(id:1){id} }');
      assert.deepEqual(failed.errors, [
        {
          message: 'Internal server error.',
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        },
      ]);
    } finally {
      context.database.query = original;
    }
    assert.equal(
      (await context.request('{ healthCheck }')).data.healthCheck,
      'ok',
    );
  });
  void it('rejects oversized actual POST bodies and GET/POST query text before SQL', async () => {
    for (const method of ['GET', 'POST']) {
      const healthy = '{ healthCheck }' + ' '.repeat(16384 - 15);
      const accepted = await context.app.inject(
        method === 'POST'
          ? post({ query: healthy })
          : {
              method,
              url: '/graphql?query=' + encodeURIComponent(healthy),
              headers: { 'apollo-require-preflight': 'true' },
            },
      );
      assert.equal(accepted.statusCode, 200);
      const before = sql;
      const query = healthy + ' ';
      const rejected = await context.app.inject(
        method === 'POST'
          ? post({ query })
          : {
              method,
              url: '/graphql?query=' + encodeURIComponent(query),
              headers: { 'apollo-require-preflight': 'true' },
            },
      );
      assert.equal(rejected.statusCode, 413);
      assert.equal(sql, before);
    }
    const before = sql;
    const rejected = await context.app.inject(
      post({
        query: '{healthCheck}',
        variables: { ignored: 'x'.repeat(65536) },
      }),
    );
    assert.equal(rejected.statusCode, 413);
    assert.equal(sql, before);
    assert.doesNotMatch(rejected.body, /stack|Fastify|bodyLimit|65536/);
  });
  void it('rejects alias expansion and list complexity including repeated nested fragments before SQL', async () => {
    const cases = [
      `{ ${Array.from({ length: 21 }, (_, i) => `a${i}:healthCheck`).join(' ')} }`,
      `query { ...A ...A } fragment A on Query { ${Array.from({ length: 11 }, (_, i) => `a${i}:healthCheck`).join(' ')} }`,
      `{ ${Array.from({ length: 20 }, (_, i) => `a${i}:gamesByNomination(nominationType:"gotm",limit:500){id titleWorld}`).join(' ')} }`,
      `query($n:Int!){ ${Array.from({ length: 20 }, (_, i) => `a${i}:nominations(limit:$n){id}`).join(' ')} }`,
    ];
    for (const [index, query] of cases.entries()) {
      const before = sql;
      const rejected = await context.request(query, { n: 500 });
      assert.equal(sql, before);
      assert.equal(
        rejected.errors[0].extensions.code,
        index < 2 ? 'GRAPHQL_VALIDATION_FAILED' : 'QUERY_LIMIT_EXCEEDED',
        query,
      );
    }
    const healthy = await context.request(
      '{ gamesByNomination(nominationType:"gotm",limit:500){id} }',
    );
    assert.equal(healthy.errors, undefined, JSON.stringify(healthy));
  });
  void it('validates root pages before any SQL, even beside a healthy root', async () => {
    for (const args of ['limit:0', 'limit:501', 'offset:-1', 'offset:100001']) {
      for (const selection of [
        `nominations(${args}){id}`,
        `gotyThemesByYear(${args}){categoryTitles}`,
      ]) {
        const before = sql;
        const failed = await context.request(`{ healthCheck ${selection} }`);
        assert.equal(sql, before);
        assert.equal(failed.errors[0].extensions.code, 'BAD_USER_INPUT');
      }
    }
  });
  void it('refuses batches, persisted fallbacks and unsupported transport paths', async () => {
    for (const options of [
      post([{ query: '{healthCheck}' }]),
      post({
        extensions: {
          persistedQuery: { version: 1, sha256Hash: 'a'.repeat(64) },
        },
      }),
      post({
        query: '{healthCheck}',
        extensions: {
          persistedQuery: { version: 1, sha256Hash: 'a'.repeat(64) },
        },
      }),
      { method: 'PUT', url: '/graphql', payload: { query: '{healthCheck}' } },
      post('query {healthCheck}', { 'content-type': 'application/graphql' }),
    ]) {
      const before = sql;
      const response = await context.app.inject(options);
      assert.ok(response.statusCode >= 400);
      assert.equal(sql, before);
      assert.doesNotMatch(
        response.body,
        /stacktrace|sha256|persistedQuery|Cannot|Fastify/,
      );
    }
  });
});

void it('shares concurrent GET/POST rate admission and ignores spoofed forwarding headers by default', async () => {
  const context = await startTestContext({
    configuration: { API_RATE_LIMIT: '3' },
  });
  let sql = 0;
  const original = context.database.query.bind(context.database);
  context.database.query = (...args) => {
    sql++;
    return original(...args);
  };
  try {
    await context.app.listen(0, '127.0.0.1');
    const address = context.fastify.server.address();
    const url = `http://127.0.0.1:${address.port}/graphql`;
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        fetch(i % 2 ? url + '?query=%7BhealthCheck%7D' : url, {
          method: i % 2 ? 'GET' : 'POST',
          headers: {
            'content-type': 'application/json',
            'apollo-require-preflight': 'true',
            'x-forwarded-for': `192.0.2.${i + 1}`,
            'x-real-ip': `192.0.2.${i + 1}`,
            forwarded: `for=192.0.2.${i + 1}`,
          },
          ...(i % 2
            ? {}
            : { body: JSON.stringify({ query: '{healthCheck}' }) }),
          signal: AbortSignal.timeout(5000),
        }),
      ),
    );
    assert.equal(responses.filter((r) => r.status === 200).length, 3);
    assert.equal(responses.filter((r) => r.status === 429).length, 7);
    assert.equal(sql, 3);
    for (const response of responses) {
      if (response.status === 429) {
        assert.ok(Number(response.headers.get('retry-after')) > 0);
        assert.deepEqual(await response.json(), {
          errors: [
            {
              message: 'Too many requests.',
              extensions: { code: 'RATE_LIMITED' },
            },
          ],
        });
      } else assert.equal((await response.json()).data.healthCheck, 'ok');
    }
  } finally {
    await context.close();
    assert.equal(remainingContainer(context.containerId), '');
  }
});

void it('disables IDE and introspection in production even if development tools are requested', async () => {
  const context = await startTestContext({
    configuration: { NODE_ENV: 'production', API_DEVELOPMENT_TOOLS: 'true' },
  });
  try {
    const response = await context.request(
      '{ __schema { queryType { name } } }',
    );
    assert.equal(response.data, undefined);
    assert.equal(
      response.errors[0].extensions.code,
      'GRAPHQL_VALIDATION_FAILED',
    );
    const ide = await context.app.inject({
      method: 'GET',
      url: '/graphql',
      headers: { accept: 'text/html' },
    });
    assert.doesNotMatch(ide.body, /graphiql|unpkg|Apollo Sandbox/i);
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
  } finally {
    await context.close();
  }
});
