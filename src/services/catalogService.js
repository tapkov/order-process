import { AppError } from '../utils/errors.js';

function toStock(value) {
  const stock = Number(value);
  return Number.isFinite(stock) ? stock : null;
}

/**
 * Клиент сервиса каталога.
 * Пути прототипные и должны быть сверены с реальным контрактом каталога.
 */
export function createCatalogService({ client }) {
  return {
    async getProduct(productId, { correlationId }) {
      const response = await client.request({
        method: 'GET',
        path: `/products/${encodeURIComponent(productId)}`,
        correlationId,
        idempotent: true
      });

      if (response.status === 404) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден в каталоге', { productId });
      }

      if (response.status === 503) {
        throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Сервис каталога недоступен', {
          status: response.status
        });
      }

      if (response.status !== 200) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Каталог вернул некорректный ответ', {
          status: response.status
        });
      }

      const stock = toStock(response.data?.stock);

      if (!response.isJson || response.data?.id === undefined || stock === null) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Каталог вернул некорректный ответ', {
          reason: 'invalid_payload'
        });
      }

      return {
        id: String(response.data.id),
        name: response.data.name === undefined ? '' : String(response.data.name),
        stock
      };
    },

    /**
     * Атомарное резервирование/списание остатка.
     * Ожидается, что каталог сам проверяет достаточность остатка.
     */
    async reserveStock({ productId, quantity, correlationId }) {
      const response = await client.request({
        method: 'POST',
        path: `/products/${encodeURIComponent(productId)}/reservations`,
        body: { quantityToDeduct: quantity },
        correlationId,
        idempotent: false
      });

      if (response.status === 409) {
        throw new AppError(409, 'INSUFFICIENT_STOCK', 'Недостаточно товара на складе', {
          productId,
          requested: quantity
        });
      }

      if (response.status === 404) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден в каталоге', { productId });
      }

      if (response.status === 503) {
        throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Сервис каталога недоступен', {
          status: response.status
        });
      }

      if (response.status !== 200) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Каталог не подтвердил списание остатка', {
          status: response.status
        });
      }

      const stock = toStock(response.data?.stock);

      if (!response.isJson || stock === null) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'Каталог вернул некорректный ответ', {
          reason: 'invalid_payload'
        });
      }

      return { stock, reserved: toStock(response.data?.reserved) ?? quantity };
    }
  };
}
