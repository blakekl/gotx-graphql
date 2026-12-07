import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { it } from 'node:test';
import { Pool } from 'pg';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';
import { waitForSqlReady } from './synthetic-postgres-readiness.mjs';

void it('retries real pg connection resets before reaching actual PostgreSQL SQL readiness', async () => {
  const context = await startTestContext();
  const sockets = new Set();
  let connections = 0;
  let pool;
  const proxy = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    if (++connections <= 2) {
      socket.resetAndDestroy();
      return;
    }
    const upstream = connect({ host: '127.0.0.1', port: context.pool.options.port });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  try {
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    pool = new Pool({
      ...context.pool.options,
      port: proxy.address().port,
    });
    const errors = [];
    const probingPool = {
      async query(query) {
        try { return await pool.query(query); }
        catch (error) { errors.push(error); throw error; }
      },
    };
    await waitForSqlReady(probingPool);
    assert.equal(connections, 3);
    assert.equal(errors.length, 2);
    assert.ok(errors.every((error) => /ECONNRESET|Connection terminated/.test(error.message)));
    assert.equal((await pool.query('SELECT 42 AS answer')).rows[0].answer, 42);
    assert.equal(pool.totalCount, 1);
    assert.equal(pool.idleCount, 1);
  } finally {
    try {
      if (pool) await pool.end();
    } finally {
      for (const socket of sockets) socket.destroy();
      if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
      await context.close();
      assert.equal(remainingContainer(context.containerId), '');
    }
  }
});

void it('removes its exact owned container after a setup hook fails and preserves that error', async () => {
  const failure = new Error('synthetic setup failure after SQL readiness');
  let ownedId;
  await assert.rejects(startTestContext({
    initialize: ({ containerId }) => {
      ownedId = containerId;
      throw failure;
    },
  }), (error) => error === failure);
  assert.ok(ownedId);
  assert.equal(remainingContainer(ownedId), '');
});

void it('refuses TCP acceptance without SQL readiness within a bounded startup budget', { timeout: 5000 }, async () => {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    // Intentionally never complete the PostgreSQL startup handshake.
  });
  let pool;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    pool = new Pool({
      host: '127.0.0.1',
      port: server.address().port,
      user: 'synthetic',
      database: 'synthetic',
      password: '',
      max: 1,
      connectionTimeoutMillis: 100,
    });
    const started = performance.now();
    await assert.rejects(waitForSqlReady(pool, { budgetMs: 300 }), (error) => {
      assert.match(error.message, /SQL readiness deadline exhausted/);
      assert.match(error.cause.message, /connection timeout/);
      return true;
    });
    assert.ok(performance.now() - started < 1500);
    assert.equal(pool.totalCount, 0);
  } finally {
    try { if (pool) await pool.end(); }
    finally {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
  }
});
