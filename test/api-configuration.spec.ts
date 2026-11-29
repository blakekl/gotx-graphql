import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import {
  apiConfiguration,
  canonicalIp,
} from '../src/validation/api-configuration.js';

describe('explicit API configuration', () => {
  it('defaults to closed browser/proxy/development policy and finite bounds', () => {
    const config = apiConfiguration(new ConfigService({}));
    expect(config).toMatchObject({
      origins: [],
      trustProxy: false,
      developmentTools: false,
      bodyBytes: 65536,
      queryBytes: 16384,
      aliases: 20,
      depth: 8,
      complexity: 10000,
      rate: 120,
      windowMs: 60000,
      identities: 10000,
    });
  });
  it('rejects malformed origins, proxy trusts, tool switches and numeric bounds', () => {
    for (const [key, values] of Object.entries({
      API_CORS_ORIGINS: [
        '*',
        'null',
        'https://example.test/',
        'https://user:pass@example.test',
        'https://example.test/path',
        'https://example.test,',
        ' https://example.test',
        'ftp://example.test',
      ],
      API_TRUSTED_PROXIES: [
        'true',
        '1',
        'example.test',
        '127.0.0.1/33',
        '::1/129',
        '127.0.0.1/-1',
        '127.0.0.1/1/2',
        '',
      ],
      API_DEVELOPMENT_TOOLS: ['TRUE', '', '1'],
    }))
      for (const value of values)
        expect(() =>
          apiConfiguration(new ConfigService({ [key]: value })),
        ).toThrow();
    for (const [key, maximum] of Object.entries({
      API_BODY_BYTES: 1048576,
      API_QUERY_BYTES: 65536,
      API_ALIASES: 100,
      API_DEPTH: 20,
      API_COMPLEXITY: 100000,
      API_RATE_LIMIT: 10000,
      API_RATE_WINDOW_MS: 3600000,
      API_RATE_IDENTITIES: 100000,
    })) {
      for (const value of [
        '',
        '0',
        '-1',
        '1.5',
        'Infinity',
        'NaN',
        '1e2',
        String(maximum + 1),
      ])
        expect(() =>
          apiConfiguration(new ConfigService({ [key]: value })),
        ).toThrow();
      expect(() =>
        apiConfiguration(new ConfigService({ [key]: String(maximum) })),
      ).not.toThrow();
    }
  });
  it('never infers development tools from a missing mode or production opt-in', () => {
    vi.stubEnv('NODE_ENV', undefined);
    try {
      for (const NODE_ENV of [undefined, 'production', 'development']) {
        const config = new ConfigService({
          NODE_ENV,
          API_DEVELOPMENT_TOOLS: 'true',
        });
        expect(apiConfiguration(config).developmentTools).toBe(false);
      }
      for (const NODE_ENV of ['local', 'test']) {
        expect(
          apiConfiguration(new ConfigService({ NODE_ENV })).developmentTools,
        ).toBe(false);
        expect(
          apiConfiguration(
            new ConfigService({ NODE_ENV, API_DEVELOPMENT_TOOLS: 'true' }),
          ).developmentTools,
        ).toBe(true);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('normalizes IPv6 spellings and mapped IPv4 before admission', () => {
    expect(canonicalIp('::ffff:c000:201')).toBe('192.0.2.1');
    expect(canonicalIp('::ffff:192.0.2.1')).toBe('192.0.2.1');
    expect(canonicalIp('2001:0db8:0:0:0:0:0:1')).toBe('2001:db8::1');
  });
});
