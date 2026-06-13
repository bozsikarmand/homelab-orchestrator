import { readFileSync, writeFileSync, existsSync } from 'fs';

const DEFAULT_ENV_PATH = '/opt/orchestrator/.env';

/**
 * Parse a simple KEY=VALUE .env file into a record.
 * Supports quoted values (single or double) and skips comments/blank lines.
 */
export function parseEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    // Strip surrounding quotes
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1).replace(/\\(.)/g, '$1');
      }
    }

    result[key] = value;
  }

  return result;
}

/**
 * Serialize a record to .env format. Values with special chars are quoted.
 */
export function stringifyEnv(env: Record<string, string>): string {
  const lines = Object.entries(env).map(([key, value]) => {
    const needsQuotes = value === '' || /[\s#"'\\]/.test(value);
    if (needsQuotes) {
      const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `${key}="${escaped}"`;
    }
    return `${key}=${value}`;
  });

  return lines.join('\n') + '\n';
}

/**
 * Read the .env file at the given path (default: /opt/orchestrator/.env).
 */
export function readEnvFile(path = DEFAULT_ENV_PATH): Record<string, string> {
  if (!existsSync(path)) return {};
  const content = readFileSync(path, 'utf8');
  return parseEnv(content);
}

/**
 * Write a record to the .env file at the given path.
 */
export function writeEnvFile(env: Record<string, string>, path = DEFAULT_ENV_PATH): void {
  writeFileSync(path, stringifyEnv(env), { mode: 0o600 });
}

/**
 * Update a single key in the .env file. Creates the file/key if missing.
 */
export function updateEnvValue(key: string, value: string, path = DEFAULT_ENV_PATH): void {
  const env = readEnvFile(path);
  env[key] = value;
  writeEnvFile(env, path);
}

/**
 * Read a single key from the .env file.
 */
export function getEnvValue(key: string, path = DEFAULT_ENV_PATH): string | undefined {
  return readEnvFile(path)[key];
}
