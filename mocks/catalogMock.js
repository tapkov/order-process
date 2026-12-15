import { sendJson, sendText, readJson, hang, createHttpMockServer } from './mockUtils.js';

export const DEFAULT_PRODUCTS = [
  { id: '1001', name: 'Клавиатура', stock: 15 },
  { id: '1002', name: 'Мышь', stock: 3 },
  { id: '1003', name: 'Монитор', stock: 0 },
  { id: '1004', name: 'Кабель USB-C', stock: 1 }
];

const ALLOWED_FAIL_MODES = new Set([
  'none',
  'unavailable',
  'error500',
  'invalid_json',
  'timeout',
  'reservation_fail',
  'reservation_insufficient'
]);

function cloneProducts(products) {
  return products.map((product) => ({ ...product }));
}

/**
 * Тестовая заглушка сервиса каталога.
 * Остаток изменяется синхронно, поэтому проверка и списание атомарны
 * в пределах одного процесса.
 */
export function createCatalogMock({ products: initialProducts = DEFAULT_PRODUCTS } = {}) {
  const seed = cloneProducts(initialProducts);
  let products = cloneProducts(seed);
  let failMode = 'none';
  const calls = { getProduct: 0, reserve: 0 };

  function reset() {
    products = cloneProducts(seed);
    failMode = 'none';
    calls.getProduct = 0;
    calls.reserve = 0;
  }

  function getState() {
    return {
      failMode,
      calls: { ...calls },
      products: cloneProducts(products).sort((a, b) => a.id.localeCompare(b.id))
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
      sendText(res, 200, '<html>not a json response</html>', 'text/html; charset=utf-8');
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

    if (url.pathname === '/_admin/product' && req.method === 'POST') {
      const body = await readJson(req);
      const id = String(body?.id || '').trim();

      if (!id) {
        sendJson(res, 400, { code: 'INVALID_PRODUCT' });
        return;
      }

      const existing = products.find((product) => product.id === id);
      const next = {
        id,
        name: body?.name === undefined ? existing?.name || 'Товар' : String(body.name),
        stock: Number.isFinite(Number(body?.stock)) ? Number(body.stock) : existing?.stock ?? 0
      };

      if (existing) {
        Object.assign(existing, next);
      } else {
        products.push(next);
      }

      sendJson(res, 200, next);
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
        service: 'catalog-mock',
        message: 'Это заглушка сервиса каталога, а не интерфейс приложения.',
        ui: process.env.APP_URL || 'http://localhost:3000',
        endpoints: [
          'GET /products/{id}',
          'POST /products/{id}/reservations',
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

    const productMatch = url.pathname.match(/^\/products\/([^/]+)$/);

    if (productMatch && req.method === 'GET') {
      calls.getProduct += 1;
      const productId = decodeURIComponent(productMatch[1]);
      const product = products.find((item) => item.id === productId);

      if (!product) {
        sendJson(res, 404, { code: 'PRODUCT_NOT_FOUND', productId });
        return;
      }

      sendJson(res, 200, { id: product.id, name: product.name, stock: product.stock });
      return;
    }

    const reservationMatch = url.pathname.match(/^\/products\/([^/]+)\/reservations$/);

    if (reservationMatch && req.method === 'POST') {
      calls.reserve += 1;
      const productId = decodeURIComponent(reservationMatch[1]);
      const product = products.find((item) => item.id === productId);

      if (!product) {
        sendJson(res, 404, { code: 'PRODUCT_NOT_FOUND', productId });
        return;
      }

      if (failMode === 'reservation_fail') {
        sendJson(res, 500, { code: 'RESERVATION_FAILED' });
        return;
      }

      if (failMode === 'reservation_insufficient') {
        sendJson(res, 409, { code: 'INSUFFICIENT_STOCK', available: product.stock });
        return;
      }

      const body = await readJson(req);
      const quantity = Number(body?.quantityToDeduct);

      if (!Number.isInteger(quantity) || quantity <= 0) {
        sendJson(res, 400, { code: 'INVALID_QUANTITY' });
        return;
      }

      if (product.stock < quantity) {
        sendJson(res, 409, {
          code: 'INSUFFICIENT_STOCK',
          available: product.stock,
          requested: quantity
        });
        return;
      }

      product.stock -= quantity;

      sendJson(res, 200, {
        id: product.id,
        reserved: quantity,
        stock: product.stock
      });
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', path: url.pathname });
  });

  return { server, reset, getState, setFailMode: (mode) => { failMode = mode; } };
}
