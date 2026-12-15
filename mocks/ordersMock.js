import { sendJson, sendText, readJson, hang, createHttpMockServer } from './mockUtils.js';

const ALLOWED_FAIL_MODES = new Set([
  'none',
  'unavailable',
  'error500',
  'invalid_json',
  'timeout',
  'create_fail',
  'cancel_fail'
]);

/**
 * Тестовая заглушка сервиса заказов.
 */
export function createOrdersMock() {
  let orders = [];
  let idempotency = new Map();
  let nextId = 10001;
  let failMode = 'none';
  const calls = { create: 0, cancel: 0 };

  function reset() {
    orders = [];
    idempotency = new Map();
    nextId = 10001;
    failMode = 'none';
    calls.create = 0;
    calls.cancel = 0;
  }

  function getState() {
    return {
      failMode,
      calls: { ...calls },
      nextId,
      orders: orders.map((order) => ({
        ...order,
        customer: order.customer ? { ...order.customer } : null
      }))
    };
  }

  function applyGlobalFailure(res) {
    if (failMode === 'unavailable') {
      sendJson(res, 503, { code: 'SERVICE_UNAVAILABLE' });
      return true;
    }

    if (failMode === 'error500') {
      sendJson(res, 500, { code: 'INTERNAL_ERROR' });
      return true;
    }

    if (failMode === 'invalid_json') {
      sendText(res, 200, 'not-a-json', 'text/plain; charset=utf-8');
      return true;
    }

    if (failMode === 'timeout') {
      hang(res);
      return true;
    }

    return false;
  }

  async function handleAdmin(req, res, url) {
    if (url.pathname === '/_admin/state' && req.method === 'GET') {
      sendJson(res, 200, getState());
      return;
    }

    if (url.pathname === '/_admin/reset' && req.method === 'POST') {
      reset();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/_admin/fail' && req.method === 'POST') {
      const body = await readJson(req);
      const mode = String(body?.mode || 'none');

      if (!ALLOWED_FAIL_MODES.has(mode)) {
        sendJson(res, 400, { code: 'INVALID_MODE', allowed: [...ALLOWED_FAIL_MODES] });
        return;
      }

      failMode = mode;
      sendJson(res, 200, { ok: true, mode });
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND' });
  }

  const server = createHttpMockServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname.startsWith('/_admin/')) {
      await handleAdmin(req, res, url);
      return;
    }

    if (url.pathname === '/' && req.method === 'GET') {
      sendJson(res, 200, {
        service: 'orders-mock',
        message: 'Это заглушка сервиса заказов, а не интерфейс приложения.',
        ui: process.env.APP_URL || 'http://localhost:3000',
        endpoints: [
          'POST /orders',
          'POST /orders/{id}/cancel',
          'GET /_admin/state',
          'POST /_admin/reset',
          'POST /_admin/fail'
        ]
      });
      return;
    }

    if (applyGlobalFailure(res)) {
      return;
    }

    if (url.pathname === '/orders' && req.method === 'POST') {
      calls.create += 1;

      if (failMode === 'create_fail') {
        sendJson(res, 500, { code: 'ORDER_CREATE_FAILED' });
        return;
      }

      const body = await readJson(req);
      const productId = body?.productId === undefined ? '' : String(body.productId);
      const quantity = Number(body?.quantity);

      if (!productId || !Number.isInteger(quantity) || quantity <= 0) {
        sendJson(res, 400, { code: 'INVALID_ORDER' });
        return;
      }

      const keyHeader = req.headers['idempotency-key'];
      const idempotencyKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;

      if (idempotencyKey && idempotency.has(idempotencyKey)) {
        sendJson(res, 201, idempotency.get(idempotencyKey), { 'idempotent-replay': 'true' });
        return;
      }

      const order = {
        id: `ORD-${nextId}`,
        productId,
        quantity,
        customer: body?.customer ?? null,
        status: 'created',
        createdAt: new Date().toISOString()
      };

      nextId += 1;
      orders.push(order);

      const responseBody = { success: true, orderId: order.id, status: 'created' };

      if (idempotencyKey) {
        idempotency.set(idempotencyKey, responseBody);
      }

      sendJson(res, 201, responseBody);
      return;
    }

    const cancelMatch = url.pathname.match(/^\/orders\/([^/]+)\/cancel$/);

    if (cancelMatch && req.method === 'POST') {
      calls.cancel += 1;

      if (failMode === 'cancel_fail') {
        sendJson(res, 500, { code: 'CANCEL_FAILED' });
        return;
      }

      const orderId = decodeURIComponent(cancelMatch[1]);
      const order = orders.find((item) => item.id === orderId);

      if (!order) {
        sendJson(res, 404, { code: 'ORDER_NOT_FOUND', orderId });
        return;
      }

      order.status = 'cancelled';
      order.cancelledAt = new Date().toISOString();

      sendJson(res, 200, { success: true, orderId: order.id, status: 'cancelled' });
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', path: url.pathname });
  });

  return { server, reset, getState, setFailMode: (mode) => { failMode = mode; } };
}
