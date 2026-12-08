import { assertProductionConfig, base64Key32, ConfigError, envBool, envInt, parseEnv } from '@mcp-gateway/core';
import { z } from 'zod';

export const gatewayConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: envInt(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PUBLIC_URL: z.url().default('http://localhost:4000'),
  /** Base URL of the Admin UI, where approval links point (ADR-031). Unset = `PUBLIC_URL`. */
  ADMIN_UI_URL: z.url().optional(),

  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),

  /** Envelope encryption master key (32 bytes, base64). */
  GATEWAY_MASTER_KEY: base64Key32,

  /** Lifetime of session tokens issued by the Admin UI login (ADR-011). */
  AUTH_SESSION_TTL_HOURS: envInt(12),
  /** Login attempts per username + IP every 5 minutes. */
  AUTH_LOGIN_RATE_LIMIT: envInt(10),
  /** Login attempts per username every 15 minutes, whatever the IP (distributed brute force). */
  AUTH_LOGIN_USER_RATE_LIMIT: envInt(30),
  /**
   * First-run setup (ADR-024): while the instance has no user, the Admin UI creates the first admin and
   * tenant if given this secret. Unset = setup disabled (use `create-admin`). Useless once a user exists.
   */
  SETUP_TOKEN: z.string().min(16, 'SETUP_TOKEN: at least 16 characters').optional(),

  /**
   * OAuth 2.1 authorization server for MCP clients (F20, ADR-030). Off: no OAuth route exists and
   * `WWW-Authenticate` stays as before. Each tenant also opts in (`settings.oauth`).
   */
  OAUTH_ENABLED: envBool(false),
  /** Dynamic Client Registration (RFC 7591), for clients without Client ID Metadata Documents. */
  OAUTH_DCR_ENABLED: envBool(true),
  /** Access token lifetime; a tenant may only shorten it. */
  OAUTH_ACCESS_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
  /** Refresh token lifetime (rotated on every use); a tenant may only shorten it. */
  OAUTH_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Authorization code lifetime (single use). */
  OAUTH_CODE_TTL_SECONDS: z.coerce.number().int().min(10).max(600).default(60),

  /**
   * Proxies trusted for `X-Forwarded-For` (Fastify `trustProxy`): `false` (default), a hop count
   * or a comma-separated list of IPs/CIDRs. Trusting every hop lets clients choose their own IP.
   */
  TRUST_PROXY: z
    .string()
    .default('false')
    .transform((v): boolean | number | string => (v === 'false' || v === '' ? false : /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v)),

  /** Optional embeddings for tool search (API compatible with POST /embeddings). */
  EMBEDDINGS_URL: z.url().optional(),
  EMBEDDINGS_MODEL: z.string().default('text-embedding-3-small'),
  EMBEDDINGS_API_KEY: z.string().optional(),

  /** Decision-model tool router (F19, ADR-025). Off: the router is not even created. */
  TOOL_ROUTER_ENABLED: envBool(false),
  /** Open `events/stream` requests one replica accepts (ADR-032, T24); each tenant also caps per subject. */
  EVENTS_MAX_STREAMS_PER_REPLICA: z.coerce.number().int().min(1).max(100_000).default(2_000),

  /** OpenTelemetry traces (OTLP/HTTP). Without an endpoint, spans are not exported. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  /** Link from the call explorer to the trace UI (e.g. `http://jaeger:16686/trace/{traceId}`). */
  TRACE_UI_URL_TEMPLATE: z.string().optional(),
  /** Protects `/metrics` with a static Bearer (optional). */
  METRICS_TOKEN: z.string().optional(),

  /** SSRF (F11.1): allow upstreams on private/loopback networks. Production: false. */
  NETWORK_ALLOW_PRIVATE: envBool(false),

  /** Source import (ADR-014): request body limit of the import routes and download limits of URL inputs. */
  IMPORT_MAX_BYTES: envInt(10 * 1024 * 1024),
  IMPORT_FETCH_TIMEOUT_MS: envInt(15_000),
  /**
   * Operations one import may carry: reading and generating tools runs on the event loop (about
   * 50 µs per operation), so an import far above any real API would freeze every tenant.
   */
  IMPORT_MAX_OPERATIONS: envInt(5_000),

  /** Audit retention (older monthly partitions are dropped). */
  AUDIT_RETENTION_MONTHS: envInt(12),

  /** Call events (F15, ADR-016): raw retention (daily partitions) and batched writer. */
  CALL_EVENTS_RETENTION_DAYS: envInt(30),
  CALL_EVENTS_FLUSH_MS: envInt(1000),
  CALL_EVENTS_BATCH_SIZE: envInt(500),
  CALL_EVENTS_BUFFER_MAX: envInt(20_000),
  /** Hourly/daily rollups (F15.8): the dashboards' source, kept much longer than raw events. */
  CALL_ROLLUPS_RETENTION_DAYS: envInt(400),
  /** Debug capture (F15.17, ADR-017): off unless enabled; captures last minutes and items hours. */
  DEBUG_CAPTURE_ENABLED: envBool(false),
  DEBUG_CAPTURE_MAX_MINUTES: envInt(60),
  DEBUG_CAPTURE_RETENTION_HOURS: envInt(24),
  /** LGPD subject index (F15.11, ADR-017): monthly partitions kept this long. */
  SUBJECT_INDEX_RETENTION_MONTHS: envInt(12),

  /** Artifacts (F8). Without S3 configured, offloading is off (ADR-010). */
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_BUCKET: z.string().optional(),
});

export type GatewayConfig = z.output<typeof gatewayConfigSchema>;

export function loadConfig(env: Record<string, string | undefined>): GatewayConfig {
  const config = parseEnv(gatewayConfigSchema, env);
  assertProductionConfig(config, { requireMetricsToken: true });
  assertOAuthConfig(config);
  return config;
}

/**
 * `PUBLIC_URL` is the OAuth issuer and the base of every resource (ADR-030): it cannot carry a
 * query or fragment, and production requires HTTPS.
 */
function assertOAuthConfig(config: GatewayConfig): void {
  if (!config.OAUTH_ENABLED) return;
  const url = new URL(config.PUBLIC_URL);
  const issues: string[] = [];
  if (url.search || url.hash) issues.push('PUBLIC_URL: no query or fragment allowed when OAUTH_ENABLED=true (it is the OAuth issuer)');
  if (config.NODE_ENV === 'production' && url.protocol !== 'https:') {
    issues.push('PUBLIC_URL: HTTPS is required in production when OAUTH_ENABLED=true');
  }
  if (issues.length) throw new ConfigError(issues);
}
