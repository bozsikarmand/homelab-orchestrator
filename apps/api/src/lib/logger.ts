import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';

// Keys whose values must never be written to logs.
const SENSITIVE_KEYS = [
  'password',
  'secret',
  'token',
  'apiKey',
  'apiToken',
  'authorization',
  'cookie',
  'refreshToken',
  'accessToken',
  'mfaToken',
  'credentials',
  'privateKey',
  'creditCard',
  'ssn',
];

const baseLogger = pino({
  level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
  redact: {
    paths: SENSITIVE_KEYS,
    censor: '[REDACTED]',
  },
  transport: isProduction
    ? undefined
    : {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
});

function buildLogObject(args: unknown[]): Record<string, unknown> {
  if (args.length === 0) {
    return {};
  }

  const first = args[0];

  if (typeof first === 'string') {
    const rest = args.slice(1);
    if (rest.length === 0) {
      return { message: first };
    }
    const last = rest[rest.length - 1];
    if (last instanceof Error) {
      return { message: first, err: last, details: rest.slice(0, -1) };
    }
    return { message: first, details: rest };
  }

  if (typeof first === 'object' && first !== null && typeof args[1] === 'string') {
    return { ...first, message: args[1] };
  }

  return { args };
}

function createLoggerWrapper(root: pino.Logger) {
  const dispatch = (level: pino.Level, logArgs: unknown[]) => {
    root[level](buildLogObject(logArgs));
  };

  return {
    log: (...args: unknown[]) => dispatch('info', args),
    info: (...args: unknown[]) => dispatch('info', args),
    warn: (...args: unknown[]) => dispatch('warn', args),
    error: (...args: unknown[]) => dispatch('error', args),
    debug: (...args: unknown[]) => dispatch('debug', args),
    child: (bindings: Record<string, unknown>) => createLoggerWrapper(root.child(bindings)),
  };
}

export const logger = createLoggerWrapper(baseLogger);

export function getLogger(bindings?: Record<string, unknown>) {
  return bindings ? logger.child(bindings) : logger;
}
