import { AppError } from './errors.js';
import { maskPayload } from './masking.js';

function isTimeoutError(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError';
}

/**
 * HTTP-клиент для внешних сервисов.
 *
 * Возвращает { status, data, isJson, durationMs } для любого HTTP-ответа.
 * Сетевые ошибки и тайм-ауты преобразуются в AppError(503, UPSTREAM_UNAVAILABLE).
 * Повторы выполняются только для идемпотентных вызовов.
 */
export function createHttpClient({
  service,
  baseUrl,
  timeoutMs = 5000,
  retries = 0,
  logger,
  token = ''
}) {
  if (!service || !baseUrl) {
    throw new Error('createHttpClient: не заданы service и baseUrl');
  }

  async function request({
    method = 'GET',
    path: requestPath,
    body,
    correlationId,
    idempotent = false,
    headers = {}
  }) {
    const url = `${baseUrl}${requestPath}`;
    const attempts = idempotent ? Math.max(1, retries + 1) : 1;
    let lastReason = 'network_error';

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const startedAt = performance.now();

      try {
        const response = await fetch(url, {
          method,
          headers: {
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...headers
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs)
        });

        const text = await response.text();
        const durationMs = Math.round(performance.now() - startedAt);

        let data = null;
        let isJson = false;

        if (text) {
          try {
            data = JSON.parse(text);
            isJson = true;
          } catch {
            isJson = false;
          }
        }

        logger.info('upstream_call', {
          correlationId,
          service,
          method,
          path: requestPath,
          status: response.status,
          durationMs,
          attempt,
          request: body === undefined ? undefined : maskPayload(body),
          response: isJson ? maskPayload(data) : text.slice(0, 500)
        });

        return { status: response.status, data, isJson, durationMs };
      } catch (error) {
        const durationMs = Math.round(performance.now() - startedAt);
        lastReason = isTimeoutError(error)
          ? 'timeout'
          : error?.cause?.code || error?.code || error?.message || 'network_error';

        logger.warn('upstream_call_failed', {
          correlationId,
          service,
          method,
          path: requestPath,
          durationMs,
          attempt,
          error: { code: 'NETWORK_ERROR', message: lastReason }
        });
      }
    }

    throw new AppError(
      503,
      'UPSTREAM_UNAVAILABLE',
      `Сервис «${service}» недоступен`,
      { reason: lastReason, attempts }
    );
  }

  return { request };
}
