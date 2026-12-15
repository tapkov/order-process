import { AppError } from '../utils/errors.js';
import { readBody, parseJsonBody, sendJson } from '../utils/http.js';
import { validateOrderRequest, normalizeIdempotencyKey } from '../utils/validation.js';

export function createOrderController({ integration, logger, bodyLimitBytes }) {
  return {
    async create(req, res, { correlationId }) {
      const contentType = req.headers['content-type'];

      if (contentType && !/^application\/json\b/i.test(contentType)) {
        throw new AppError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Ожидается Content-Type: application/json'
        );
      }

      const rawBody = await readBody(req, bodyLimitBytes);
      const payload = parseJsonBody(rawBody);
      const order = validateOrderRequest(payload);
      const idempotencyKey = normalizeIdempotencyKey(req.headers['idempotency-key']);

      const result = await integration.createOrder(order, { correlationId, idempotencyKey });
      const headers = result.replay ? { 'idempotent-replay': 'true' } : {};

      sendJson(res, result.status, result.body, headers);

      logger.info('order_response_sent', {
        correlationId,
        status: result.status,
        orderId: result.body?.order?.id ?? result.body?.error?.orderId,
        replay: Boolean(result.replay)
      });
    }
  };
}
