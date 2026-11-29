import { ConfigService } from '@nestjs/config';
import { BlockList, isIP } from 'node:net';
import { ConfigurationError, integer } from '../database/configuration.js';

function invalid(key: string): never {
  throw new ConfigurationError(`Invalid configuration: ${key}`);
}
function entries(config: ConfigService, key: string): string[] {
  const raw = config.get<unknown>(key);
  if (raw === undefined) return [];
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.split(',').some((v) => !v || v !== v.trim())
  )
    invalid(key);
  return (raw as string).split(',');
}
export function canonicalIp(ip: string): string {
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6) return 'unknown';
  const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const a = parseInt(mapped[1], 16),
    b = parseInt(mapped[2], 16);
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}
export function apiConfiguration(config: ConfigService) {
  const origins = entries(config, 'API_CORS_ORIGINS');
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.origin !== origin ||
        parsed.username ||
        parsed.password
      )
        invalid('API_CORS_ORIGINS');
    } catch {
      invalid('API_CORS_ORIGINS');
    }
  }
  const proxies = entries(config, 'API_TRUSTED_PROXIES');
  const trusted = new BlockList();
  for (const proxy of proxies) {
    const parts = proxy.split('/');
    const version = isIP(parts[0]);
    if (
      !version ||
      parts.length > 2 ||
      (parts.length === 2 && !/^\d+$/.test(parts[1]))
    )
      invalid('API_TRUSTED_PROXIES');
    const family = version === 4 ? 'ipv4' : 'ipv6';
    if (parts.length === 1) trusted.addAddress(parts[0], family);
    else {
      const prefix = Number(parts[1]);
      if (prefix < 0 || prefix > (version === 4 ? 32 : 128))
        invalid('API_TRUSTED_PROXIES');
      trusted.addSubnet(parts[0], prefix, family);
    }
  }
  const tools = config.get<unknown>('API_DEVELOPMENT_TOOLS');
  if (tools !== undefined && tools !== 'true' && tools !== 'false')
    invalid('API_DEVELOPMENT_TOOLS');
  return {
    origins,
    trustProxy: proxies.length
      ? (address: string) => {
          const normalized = canonicalIp(address);
          return trusted.check(
            normalized,
            isIP(normalized) === 4 ? 'ipv4' : 'ipv6',
          );
        }
      : (false as const),
    developmentTools:
      tools === 'true' &&
      ['local', 'test'].includes(config.get<string>('NODE_ENV') ?? ''),
    bodyBytes: integer(config, 'API_BODY_BYTES', 65536, 1048576),
    queryBytes: integer(config, 'API_QUERY_BYTES', 16384, 65536),
    aliases: integer(config, 'API_ALIASES', 20, 100),
    depth: integer(config, 'API_DEPTH', 8, 20),
    complexity: integer(config, 'API_COMPLEXITY', 10000, 100000),
    rate: integer(config, 'API_RATE_LIMIT', 120, 10000),
    windowMs: integer(config, 'API_RATE_WINDOW_MS', 60000, 3600000),
    identities: integer(config, 'API_RATE_IDENTITIES', 10000, 100000),
  };
}
export type ApiConfiguration = ReturnType<typeof apiConfiguration>;
