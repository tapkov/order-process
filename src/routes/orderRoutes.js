import { AppError } from '../utils/errors.js';

export function createOrderRoutes({ orderController }) {
  return async function handleOrderRoutes(req, res, url, context) {
    if (url.pathname === '/api/orders' || url.pathname === '/api/orders/') {
      if (req.method !== 'POST') {
        throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Метод не поддерживается', {
          allowed: ['POST']
        });
      }

      await orderController.create(req, res, context);
      return true;
    }

    return false;
  };
}
