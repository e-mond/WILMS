const DEFAULT_PORT = 4000;

const nodeEnv = process.env.NODE_ENV ?? 'development';

const DEV_FALLBACK_SESSION_SECRET = 'wilms-dev-session-secret-change-me';

function isBuildPhase(): boolean {
  return process.env.NEXT_PHASE === 'phase-production-build';
}

function resolveSessionSecret(): string {
  const secret = process.env.WILMS_SESSION_SECRET?.trim();

  if (secret) {
    return secret;
  }

  // Next.js page-data collection imports route handlers at build time; do not
  // embed a fallback secret. Runtime paths fail closed via getRuntimeSessionSecret().
  if (isBuildPhase()) {
    return '';
  }

  if (nodeEnv === 'production') {
    if (
      process.env.VERCEL === '1' ||
      process.env.WILMS_RUNTIME?.trim().toLowerCase() === 'serverless'
    ) {
      return '';
    }
    throw new Error('WILMS_SESSION_SECRET is required in production.');
  }

  return DEV_FALLBACK_SESSION_SECRET;
}

/**
 * Returns the active session signing/verification secret at runtime.
 * Fails closed when missing or using the dev default in production.
 */
export function getRuntimeSessionSecret(): string {
  const runtimeSecret = process.env.WILMS_SESSION_SECRET?.trim();
  const candidate = (runtimeSecret || env.sessionSecret).trim();

  if (!candidate) {
    throw new Error('WILMS_SESSION_SECRET is required and cannot be empty.');
  }

  const currentEnv = (process.env.NODE_ENV ?? nodeEnv).trim().toLowerCase();
  if (currentEnv === 'production' && candidate === DEV_FALLBACK_SESSION_SECRET) {
    throw new Error('WILMS_SESSION_SECRET must be set to a secure secret in production.');
  }

  return candidate;
}

function resolveTrustProxy(): boolean {
  const raw = process.env.WILMS_TRUST_PROXY?.trim().toLowerCase();
  if (raw === 'true' || raw === '1') {
    return true;
  }
  if (raw === 'false' || raw === '0') {
    return false;
  }
  return nodeEnv === 'production';
}

export const env = {
  port: Number(process.env.WILMS_API_PORT ?? process.env.API_PORT ?? process.env.PORT ?? DEFAULT_PORT),
  host: process.env.WILMS_API_HOST ?? (nodeEnv === 'production' ? '0.0.0.0' : '127.0.0.1'),
  nodeEnv,
  corsOrigin: process.env.WILMS_CORS_ORIGIN ?? 'http://127.0.0.1:3000',
  uploadDir: process.env.WILMS_UPLOAD_DIR ?? '.wilms-uploads',
  sessionDurationMs: 24 * 60 * 60 * 1000,
  sessionSecret: resolveSessionSecret(),
  minGroupSize: Number(process.env.WILMS_MIN_GROUP_SIZE ?? 5),
  maxGroupSize: Number(process.env.WILMS_MAX_GROUP_SIZE ?? 15),
  databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  trustProxy: resolveTrustProxy(),
  trustProxyHops: Number(process.env.WILMS_TRUST_PROXY_HOPS ?? 1),
  gitCommit: resolveGitCommit(),
  appUrl: process.env.WILMS_APP_URL?.trim() || process.env.WILMS_CORS_ORIGIN?.trim() || undefined,
  /** Optional bearer token for Prometheus scrapes of GET /ops/metrics */
  metricsScrapeToken: process.env.WILMS_METRICS_TOKEN?.trim() || undefined,
  /**
   * Optional bearer / x-wilms-scheduler-token for HTTP-triggered cron jobs
   * (POST /notifications/scheduler/run, POST /communications/scheduler/run).
   */
  schedulerToken: process.env.WILMS_SCHEDULER_TOKEN?.trim() || undefined,
  /** Redis URL for BullMQ (optional — falls back to in-process jobs). */
  redisUrl: process.env.REDIS_URL?.trim() || process.env.WILMS_REDIS_URL?.trim() || undefined,
  /** Prefix for BullMQ queue names */
  queuePrefix: process.env.WILMS_QUEUE_PREFIX?.trim() || 'wilms',
};

function resolveGitCommit(): string | undefined {
  const railway = process.env.RAILWAY_GIT_COMMIT_SHA?.trim();
  const vercel = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  const manual = process.env.WILMS_GIT_COMMIT?.trim();
  // Platform-injected SHAs win over stale manual dashboard overrides.
  return railway || vercel || manual || undefined;
}
