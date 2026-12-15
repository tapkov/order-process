import { AppError } from '../utils/errors.js';

/**
 * Сервис интеграции: управляет последовательностью операций оформления заказа.
 *
 * 1. Проверка остатка в каталоге.
 * 2. Создание заказа.
 * 3. Атомарное списание остатка.
 * 4. При сбое списания — компенсация (отмена заказа) либо фиксация
 *    состояния «требуется повторная обработка».
 */
export function createIntegrationService({ catalog, orders, logger, reconciliation, idempotency }) {
  if (!reconciliation) {
    throw new Error('createIntegrationService: не передан журнал reconciliation');
  }

  async function handleStockFailure({ error, createdOrder, orderData, correlationId }) {
    const stockError = {
      code: error?.code || 'STOCK_UPDATE_FAILED',
      message: error?.message || 'Не удалось обновить остаток'
    };

    logger.error('stock_update_failed', {
      correlationId,
      orderId: createdOrder.id,
      productId: orderData.productId,
      quantity: orderData.quantity,
      error: stockError
    });

    let cancelled = false;
    let cancelError = null;

    try {
      await orders.cancelOrder(createdOrder.id, { correlationId });
      cancelled = true;
      logger.warn('compensation_completed', {
        correlationId,
        orderId: createdOrder.id,
        action: 'order_cancelled'
      });
    } catch (cancelFailure) {
      cancelError = {
        code: cancelFailure?.code || 'CANCEL_FAILED',
        message: cancelFailure?.message || 'Не удалось отменить заказ'
      };
      logger.error('compensation_failed', {
        correlationId,
        orderId: createdOrder.id,
        error: cancelError
      });
    }

    if (cancelled) {
      if (stockError.code === 'INSUFFICIENT_STOCK') {
        throw new AppError(409, 'INSUFFICIENT_STOCK', 'Недостаточно товара на складе', {
          productId: orderData.productId,
          orderId: createdOrder.id,
          compensated: true
        });
      }

      if (stockError.code === 'PRODUCT_NOT_FOUND') {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден в каталоге', {
          productId: orderData.productId,
          orderId: createdOrder.id,
          compensated: true
        });
      }

      if (stockError.code === 'UPSTREAM_UNAVAILABLE') {
        throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Сервис каталога недоступен; заказ отменён', {
          orderId: createdOrder.id,
          compensated: true
        });
      }

      throw new AppError(502, 'STOCK_UPDATE_FAILED', 'Не удалось обновить остаток; заказ отменён', {
        orderId: createdOrder.id,
        compensated: true
      });
    }

    reconciliation.error('order_pending_reconciliation', {
      correlationId,
      orderId: createdOrder.id,
      productId: orderData.productId,
      quantity: orderData.quantity,
      stockError,
      cancelError,
      actionRequired:
        'Проверить заказ и остаток вручную: при необходимости отменить заказ или повторить списание'
    });

    return {
      status: 202,
      body: {
        success: false,
        error: {
          code: 'ORDER_PENDING_RECONCILIATION',
          message:
            'Заказ создан, но остаток не подтверждён. Требуется повторная обработка или ручная проверка.',
          orderId: createdOrder.id,
          correlationId
        }
      }
    };
  }

  async function processOrder(order, correlationId, idempotencyKey) {
    const { productId, quantity } = order;

    logger.info('order_processing_started', {
      correlationId,
      productId,
      quantity,
      customer: order.customer
    });

    const product = await catalog.getProduct(productId, { correlationId });

    logger.info('catalog_product_checked', {
      correlationId,
      productId,
      productName: product.name,
      stock: product.stock,
      requestedQuantity: quantity
    });

    if (product.stock < quantity) {
      logger.warn('insufficient_stock', {
        correlationId,
        productId,
        available: product.stock,
        requested: quantity
      });

      throw new AppError(409, 'INSUFFICIENT_STOCK', 'Недостаточно товара на складе', {
        productId,
        available: product.stock,
        requested: quantity
      });
    }

    const createdOrder = await orders.createOrder({
      productId,
      quantity,
      customer: order.customer,
      correlationId,
      idempotencyKey
    });

    logger.info('order_created', {
      correlationId,
      orderId: createdOrder.id,
      productId,
      quantity
    });

    let stock;
    try {
      stock = await catalog.reserveStock({ productId, quantity, correlationId });
    } catch (error) {
      return handleStockFailure({ error, createdOrder, orderData: order, correlationId });
    }

    logger.info('stock_reserved', {
      correlationId,
      orderId: createdOrder.id,
      productId,
      quantity,
      remainingStock: stock.stock
    });

    return {
      status: 201,
      body: {
        success: true,
        message: 'Заказ оформлен',
        order: {
          id: createdOrder.id,
          productId,
          quantity,
          status: 'created',
          remainingStock: stock.stock
        }
      }
    };
  }

  return {
    async createOrder(order, { correlationId, idempotencyKey }) {
      let fingerprint = null;

      if (idempotencyKey) {
        fingerprint = idempotency.fingerprint(order);
        const state = idempotency.begin(idempotencyKey, fingerprint);

        if (state.state === 'conflict') {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Ключ идемпотентности уже использован для другого запроса'
          );
        }

        if (state.state === 'in_progress') {
          throw new AppError(
            409,
            'REQUEST_IN_PROGRESS',
            'Запрос с этим ключом идемпотентности уже обрабатывается'
          );
        }

        if (state.state === 'completed') {
          logger.info('idempotent_replay', { correlationId, idempotencyKey });
          return { status: state.status, body: state.body, replay: true };
        }
      }

      try {
        const result = await processOrder(order, correlationId, idempotencyKey);

        if (idempotencyKey) {
          idempotency.complete(idempotencyKey, result);
        }

        logger.info('order_completed', {
          correlationId,
          orderId: result.body?.order?.id ?? result.body?.error?.orderId,
          status: result.status,
          idempotencyKey: idempotencyKey || undefined
        });

        return result;
      } catch (error) {
        // Ошибка не фиксируется как окончательный результат: клиент вправе повторить запрос.
        if (idempotencyKey) {
          idempotency.release(idempotencyKey);
        }
        throw error;
      }
    }
  };
}
