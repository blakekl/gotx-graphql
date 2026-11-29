import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { getIntrospectionQuery } from 'graphql';
import { setTimeout } from 'node:timers/promises';
import { request as httpRequest } from 'node:http';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';
import { loadTheme, loadDashboard } from './public-operations.ts';

void describe('adversarial HTTP boundaries', () => {
  let context;
  let calls = 0;
  before(async () => {
    context = await startTestContext({
      configuration: { API_RATE_LIMIT: '10000' },
    });
    const original = context.database.query.bind(context.database);
    context.database.query = (...args) => {
      calls++;
      return original(...args);
    };
  });
  after(async () => {
    await context.close();
    assert.equal(remainingContainer(context.containerId), '');
  });
  void it('supports standard introspection only in explicit test tools mode', async () => {
    const response = await context.request(getIntrospectionQuery());
    assert.equal(response.errors, undefined, JSON.stringify(response));
    assert.equal(response.data.__schema.queryType.name, 'Query');
  });
  void it('bounds depth, unused definitions, cycles and repeated fragment DAGs without executing SQL', async () => {
    const cases = [
      '{ healthCheck __type(name:"Query") { fields { type { ofType { ofType { ofType { ofType { ofType { ofType { name } } } } } } } } } }',
      'query Good { healthCheck } query Bad { ' +
        Array.from({ length: 21 }, (_, i) => `a${i}:healthCheck`).join(' ') +
        ' }',
      'query { healthCheck } fragment Unused on Query { ' +
        Array.from({ length: 21 }, (_, i) => `a${i}:healthCheck`).join(' ') +
        ' }',
      'query { ...A } fragment A on Query { ...B } fragment B on Query { ...A }',
      'query { ...F0 } ' +
        Array.from(
          { length: 16 },
          (_, i) =>
            `fragment F${i} on Query { ${i === 15 ? 'healthCheck' : `...F${i + 1} ...F${i + 1}`} }`,
        ).join(' '),
      '{ ' +
        '... on Query { '.repeat(34) +
        'healthCheck' +
        ' }'.repeat(34) +
        ' }',
    ];
    for (const query of cases) {
      const before = calls;
      const response = await context.app.inject({
        method: 'POST',
        url: '/graphql',
        payload: {
          query,
          operationName: query.startsWith('query Good') ? 'Good' : undefined,
        },
      });
      assert.ok(response.json().errors?.length, query);
      assert.equal(calls, before);
      assert.doesNotMatch(response.body, /stacktrace|RangeError|Maximum call/);
    }
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
  });
  void it('meters selected operation variables and directives conservatively on cached documents', async () => {
    const query =
      'query Small { healthCheck } query Large($n:Int!, $skip:Boolean!) { ' +
      Array.from(
        { length: 20 },
        (_, i) => `a${i}:nominations(limit:$n) @skip(if:$skip) {id}`,
      ).join(' ') +
      ' }';
    const small = await context.app.inject({
      method: 'POST',
      url: '/graphql',
      payload: { query, operationName: 'Small' },
    });
    assert.equal(small.json().data.healthCheck, 'ok');
    for (const skip of [true, false]) {
      const before = calls;
      const large = await context.app.inject({
        method: 'POST',
        url: '/graphql',
        payload: { query, operationName: 'Large', variables: { n: 500, skip } },
      });
      assert.equal(
        large.json().errors[0].extensions.code,
        'QUERY_LIMIT_EXCEEDED',
      );
      assert.equal(calls, before);
    }
    const healthy = await context.app.inject({
      method: 'POST',
      url: '/graphql',
      payload: {
        query,
        operationName: 'Large',
        variables: { n: 1, skip: false },
      },
    });
    assert.equal(healthy.json().errors, undefined);
  });
  void it('does not expose alternate unmetered GraphQL execution routes', async () => {
    for (const url of ['/graphql/', '/%67raphql', '/graphql%2f', '//graphql']) {
      const before = calls;
      const response = await context.app.inject({
        method: 'POST',
        url,
        payload: { query: '{healthCheck}' },
      });
      assert.ok(response.statusCode >= 400, url);
      assert.equal(calls, before, url);
    }
  });
  void it('applies UTF-8 byte bounds and actual body boundaries', async () => {
    const query = '{healthCheck}';
    const prefix = JSON.stringify({ query, padding: '' });
    const exact = JSON.stringify({
      query,
      padding: 'x'.repeat(65536 - Buffer.byteLength(prefix)),
    });
    assert.equal(Buffer.byteLength(exact), 65536);
    assert.equal(
      (
        await context.app.inject({
          method: 'POST',
          url: '/graphql',
          headers: { 'content-type': 'application/json' },
          payload: exact,
        })
      ).statusCode,
      200,
    );
    for (const payload of [
      exact + ' ',
      JSON.stringify({ query: '{healthCheck} #' + 'é'.repeat(8192) }),
    ]) {
      const before = calls;
      const response = await context.app.inject({
        method: 'POST',
        url: '/graphql',
        headers: { 'content-type': 'application/json' },
        payload,
      });
      assert.equal(response.statusCode, 413);
      assert.equal(calls, before);
    }
  });
  void it('returns sanitized bounded GraphQL errors for saturation, timeout and role outage then recovers', async () => {
    const assertFailure = async () => {
      const start = performance.now();
      const response = await context.request('{game(id:1){id}}');
      assert.deepEqual(response.errors, [
        {
          message: 'Internal server error.',
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        },
      ]);
      assert.ok(performance.now() - start < 3000);
    };
    const client = await context.applicationPool.connect();
    try {
      await assertFailure();
    } finally {
      client.release();
    }
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
    const original = context.database.query;
    context.database.query = () => original('SELECT pg_sleep(1)');
    try {
      await assertFailure();
    } finally {
      context.database.query = original;
    }
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
    await context.pool.query('ALTER ROLE api_reader NOLOGIN');
    await context.pool.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='api_reader'",
    );
    try {
      await assertFailure();
    } finally {
      await context.pool.query('ALTER ROLE api_reader LOGIN');
    }
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
    assert.equal(context.applicationPool.waitingCount, 0);
  });
});

void it('caps a real chunked HTTP body without trusting declared content length', async () => {
  const context = await startTestContext();
  let calls = 0;
  const original = context.database.query.bind(context.database);
  context.database.query = (...args) => {
    calls++;
    return original(...args);
  };
  try {
    await context.app.listen(0, '127.0.0.1');
    const address = context.fastify.server.address();
    const response = await new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port: address.port,
          path: '/graphql',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(5000),
        },
        (response) => {
          const chunks = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () =>
            resolve({
              status: response.statusCode,
              body: Buffer.concat(chunks).toString(),
            }),
          );
        },
      );
      request.on('error', reject);
      request.write('{"query":"{healthCheck}","padding":"');
      request.end('x'.repeat(65536) + '"}');
    });
    assert.equal(response.status, 413);
    assert.equal(calls, 0);
    assert.deepEqual(JSON.parse(response.body), {
      errors: [
        {
          message: 'Request exceeds supported bounds.',
          extensions: { code: 'PAYLOAD_TOO_LARGE' },
        },
      ],
    });
    assert.equal(
      (await context.request('{healthCheck}')).data.healthCheck,
      'ok',
    );
  } finally {
    await context.close();
    assert.equal(context.fastify.server.listening, false);
  }
});

void it('enables local tools deliberately while missing origin configuration stays closed', async () => {
  const context = await startTestContext({
    configuration: { NODE_ENV: 'local', API_DEVELOPMENT_TOOLS: 'true' },
  });
  try {
    const ide = await context.app.inject({
      method: 'GET',
      url: '/graphql',
      headers: { accept: 'text/html' },
    });
    assert.equal(ide.statusCode, 200);
    assert.match(ide.body, /graphiql/i);
    const allowed = await context.app.inject({
      method: 'POST',
      url: '/graphql',
      headers: { origin: 'https://dashboard.example' },
      payload: { query: '{healthCheck}' },
    });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], undefined);
    const preflight = await context.app.inject({
      method: 'OPTIONS',
      url: '/graphql',
      headers: {
        origin: 'https://dashboard.example',
        'access-control-request-method': 'POST',
      },
    });
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
    assert.equal(
      (await context.request(getIntrospectionQuery())).errors,
      undefined,
    );
  } finally {
    await context.close();
  }
});

void it('measures consumer operation costs at exact accepted and refused HTTP budgets', async () => {
  for (const [load, cost] of [
    [(send) => loadTheme(send, 1), 1635],
    [(send) => loadDashboard(send, 'gotm', '2026-01-01'), 1803],
  ]) {
    for (const budget of [cost - 1, cost]) {
      const context = await startTestContext({
        configuration: { API_COMPLEXITY: String(budget) },
      });
      let calls = 0;
      const original = context.database.query.bind(context.database);
      context.database.query = (...args) => {
        calls++;
        return original(...args);
      };
      try {
        const send = async (query, variables) => {
          const response = await context.request(query, variables);
          if (response.errors) {
            assert.equal(
              response.errors[0].extensions.code,
              'QUERY_LIMIT_EXCEEDED',
            );
            throw new Error('metered');
          }
          return response.data;
        };
        if (budget < cost) {
          await assert.rejects(load(send), /metered/);
          assert.equal(calls, 0);
        } else {
          await load(send);
          assert.equal(calls, 3);
        }
      } finally {
        await context.close();
      }
    }
  }
});

void it('trusts only configured immediate hops and canonicalizes equivalent IPv4/IPv6 clients', async () => {
  const context = await startTestContext({
    configuration: {
      API_TRUSTED_PROXIES: '127.0.0.1/32,10.0.0.0/8',
      API_RATE_LIMIT: '1',
    },
  });
  const request = (remoteAddress, chain) =>
    context.app.inject({
      method: 'POST',
      url: '/graphql',
      remoteAddress,
      headers: { 'x-forwarded-for': chain },
      payload: { query: '{healthCheck}' },
    });
  try {
    assert.equal(
      (await request('127.0.0.1', '192.0.2.1, 10.1.1.1')).statusCode,
      200,
    );
    assert.equal(
      (await request('127.0.0.1', '::ffff:192.0.2.1, 10.2.2.2')).statusCode,
      429,
    );
    assert.equal(
      (await request('127.0.0.1', '198.51.100.1, 192.0.2.2')).statusCode,
      200,
    );
    assert.equal(
      (await request('127.0.0.1', '198.51.100.2, 192.0.2.2')).statusCode,
      429,
    );
    assert.equal((await request('192.0.2.3', '198.51.100.3')).statusCode, 200);
    assert.equal((await request('192.0.2.3', '198.51.100.4')).statusCode, 429);
    assert.equal(
      (await request('2001:db8::1', '198.51.100.5')).statusCode,
      200,
    );
    assert.equal(
      (await request('2001:0db8:0:0:0:0:0:1', '198.51.100.6')).statusCode,
      429,
    );
  } finally {
    await context.close();
  }
});
void it('fails closed at identity saturation and reclaims expired slots with bounded churn', async () => {
  const context = await startTestContext({
    configuration: {
      API_RATE_IDENTITIES: '2',
      API_RATE_LIMIT: '2',
      API_RATE_WINDOW_MS: '200',
    },
  });
  const request = (remoteAddress) =>
    context.app.inject({
      method: 'POST',
      url: '/graphql',
      remoteAddress,
      payload: { query: '{healthCheck}' },
    });
  try {
    assert.equal((await request('192.0.2.1')).statusCode, 200);
    assert.equal((await request('192.0.2.2')).statusCode, 200);
    for (let i = 3; i < 30; i++)
      assert.equal((await request(`192.0.2.${i}`)).statusCode, 429);
    assert.equal((await request('192.0.2.1')).statusCode, 200);
    assert.equal((await request('192.0.2.1')).statusCode, 429);
    assert.equal(
      (await context.app.inject({ method: 'GET', url: '/health/live' }))
        .statusCode,
      200,
    );
    await setTimeout(220);
    assert.equal((await request('192.0.2.30')).statusCode, 200);
    assert.equal((await request('192.0.2.31')).statusCode, 200);
    assert.equal((await request('192.0.2.32')).statusCode, 429);
  } finally {
    await context.close();
  }
});
