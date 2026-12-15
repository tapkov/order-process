import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Простой загрузчик .env без внешних зависимостей.
 * Уже заданные переменные окружения не перезаписываются.
 */
export function loadEnvFile(filePath = path.join(process.cwd(), '.env')) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const separator = line.indexOf('=');
    if (separator === -1) {
      continue;
    }

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function readNumber(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Некорректное значение переменной ${name}: "${raw}"`);
  }

  return value;
}

function readUrl(env, name, fallback) {
  const raw = (env[name] || fallback).trim();
  return raw.replace(/\/+$/, '');
}

export function loadConfig(env = process.env) {
  return {
    port: readNumber(env, 'PORT', 3000, { min: 1, max: 65535 }),
    catalogBaseUrl: readUrl(env, 'CATALOG_BASE_URL', 'http://localhost:4001'),
    ordersBaseUrl: readUrl(env, 'ORDERS_BASE_URL', 'http://localhost:4002'),
    catalogToken: env.CATALOG_API_TOKEN || '',
    ordersToken: env.ORDERS_API_TOKEN || '',
    httpTimeoutMs: readNumber(env, 'HTTP_TIMEOUT_MS', 5000, { min: 100, max: 120000 }),
    httpRetries: readNumber(env, 'HTTP_RETRIES', 1, { min: 0, max: 5 }),
    logDir: path.resolve(PROJECT_ROOT, env.LOG_DIR || 'logs'),
    logFile: env.LOG_FILE || 'application.log',
    logMaxBytes: readNumber(env, 'LOG_MAX_BYTES', 5 * 1024 * 1024, { min: 1024 }),
    logMaxFiles: readNumber(env, 'LOG_MAX_FILES', 5, { min: 1, max: 50 }),
    idempotencyTtlMs: readNumber(env, 'IDEMPOTENCY_TTL_MS', 24 * 60 * 60 * 1000, { min: 1000 }),
    bodyLimitBytes: readNumber(env, 'BODY_LIMIT_BYTES', 100 * 1024, { min: 1024 }),
    publicDir: path.join(PROJECT_ROOT, 'public')
  };
}

export { PROJECT_ROOT };
