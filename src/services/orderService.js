import { AppError } from '../utils/errors.js';

/**
 * Клиент сервиса заказов.
 * Пути прототипные и должны быть сверены с реальным контрактом сервиса заказов.
 */
export function createOrderService({ client }) {
  return {
    async createOrder({ productId, quantity, customer, correlationId, idempotencyKey }) {
      const response = await client.request({
        method: 'POST',
        path: '/orders',
        body: { productId, quantity, customer },
        correlationId,
        // Повтор безопасен только при наличии ключа идемпотентности.
        idempotent: Boolean(idempotencyKey),
        headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}
      });

      if (response.status === 503) {
        throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Сервис заказов недоступен', {
          status: response.status
        });
      }

      if (response.status !== 200 && response.status !== 201) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Сервис заказов не создал заказ', {
          status: response.status
        });
      }

      if (!response.isJson || !response.data?.orderId) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Сервис заказов вернул некорректный ответ', {
          reason: 'invalid_payload'
        });
      }

      return {
        id: String(response.data.orderId),
        status: response.data.status === undefined ? 'created' : String(response.data.status)
      };
    },

    async cancelOrder(orderId, { correlationId }) {
      const response = await client.request({
        method: 'POST',
        path: `/orders/${encodeURIComponent(orderId)}/cancel`,
        body: { reason: 'stock_update_failed' },
        correlationId,
        idempotent: true
      });

      if (response.status === 503) {
        throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Сервис заказов недоступен', {
          status: response.status
        });
      }

      if (response.status !== 200 && response.status !== 204) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Не удалось отменить заказ', {
          orderId,
          status: response.status
        });
      }

      return { cancelled: true };
    }
  };
}
