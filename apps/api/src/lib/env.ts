import { z } from 'zod';

/**
 * Central startup environment validation.
 *
 * Previously every module read process.env directly with inline defaults —
 * a typo'd variable name degraded the system silently. This schema runs once
 * at boot: required values must be present, numeric values must parse, and
 * the validated result is the single source of truth for typed access.
 */

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // --- Database (required) ---
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  // --- Redis: cluster nodes OR a single-instance URL ---
  REDIS_CLUSTER_NODES: z.string().optional(),
  REDIS_URL: z.string().optional(),
  REDIS_PASSWORD: z.string().optional(),

  // --- Secrets backend ---
  SECRETS_BACKEND: z.enum(['openbao', 'infisical', 'bitwarden']).default('openbao'),
  OPENBAO_URL: z.string().url().optional(),
  OPENBAO_CA_CERT_PATH: z.string().optional(),
  OPENBAO_TLS_SKIP_VERIFY: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),

  // --- HTTP ---
  API_PORT: z.coerce.number().int().positive().default(3001),
  WEB_PORT: z.coerce.number().int().positive().default(8080),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),

  // --- Auth ---
  JWT_SECRET: z.string().min(1).optional(), // enforced with entropy check in utils/jwt
  JWT_EXPIRES_IN: z.string().default('15m'),

  // --- Integrations (all optional; modules fail soft when unset) ---
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),

  SENTRY_DSN: z.string().optional(),

  RESTIC_REPOSITORY: z.string().optional(),
  PVE_ENDPOINT: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

function validate(): Env {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    // Fail fast and loudly: a misconfigured deployment must never boot
    // into a silently degraded state.
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export const env: Env = validate();
