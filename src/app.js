import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './utils/errors.js';
import { sendJson } from './utils/http.js';
import { createOrderRoutes } from './routes/orderRoutes.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const STATIC_ROUTES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/app.js', 'app.js'],
  ['/favicon.svg', 'favicon.svg']
]);

function resolveCorrelationId(req) {
  const header = req.headers['x-request-id'];
  const raw = Array.isArray(header) ? header[0] : header;
  const value = raw ? String(raw).trim() : '';

  if (/^[A-Za-z0-9._:-]{1,100}$/.test(value)) {
    return value;
  }

  return crypto.randomUUID();
}

async function serveStatic(req, res, pathname, publicDir) {
  const relativePath = STATIC_ROUTES.get(pathname);

  if (!relativePath) {
    return false;
  }

  const filePath = path.join(publicDir, relativePath);
  let data;

  try {
    data = await fs.readFile(filePath);
  } catch {
    throw new AppError(500, 'INTERNAL_ERROR', 'Не удалось прочитать статический файл');
  }

  res.writeHead(200, {
    'content-type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
    'content-length': data.length,
    'cache-control': 'no-cache'
  });

  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(data);
  }

  return true;
}

function handleError(error, { res, logger, correlationId, pathname }) {
  if (res.headersSent || res.writableEnded) {
    logger.warn('response_already_sent', { correlationId, path: pathname });
    return;
  }

  if (error instanceof AppError) {
    const log = error.status >= 500 ? logger.error : logger.warn;
    log('request_failed', {
      correlationId,
      path: pathname,
      status: error.status,
      error: { code: error.code, message: error.message },
      details: error.details
    });

    if (Array.isArray(error.details?.allowed)) {
      res.setHeader('allow', error.details.allowed.join(', '));
    }

    sendJson(res, error.status, { success: false, error: error.toJSON() });
    return;
  }

  logger.error('unhandled_error', {
    correlationId,
    path: pathname,
    error: {
      name: error?.name,
      message: error?.message,
      stack: error?.stack
    }
  });

  sendJson(res, 500, {
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка модуля' }
  });
}

export function createApp({ config, logger, orderController }) {
  const orderRoutes = createOrderRoutes({ orderController });

  return async function handleRequest(req, res) {
    const startedAt = performance.now();
    const correlationId = resolveCorrelationId(req);
    let pathname = '/';

    res.setHeader('x-request-id', correlationId);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'"
    );

    res.on('finish', () => {
      logger.info('http_request', {
        correlationId,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - startedAt)
      });
    });

    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = url.pathname;

      if (pathname === '/api/health') {
        if (req.method !== 'GET') {
          throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Метод не поддерживается', {
            allowed: ['GET']
          });
        }

        sendJson(res, 200, { status: 'ok', service: 'order-integration' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (await orderRoutes(req, res, url, { correlationId })) {
          return;
        }

        throw new AppError(404, 'NOT_FOUND', 'Метод API не найден');
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (await serveStatic(req, res, pathname, config.publicDir)) {
          return;
        }

        throw new AppError(404, 'NOT_FOUND', 'Страница не найдена');
      }

      throw new AppError(404, 'NOT_FOUND', 'Ресурс не найден');
    } catch (error) {
      handleError(error, { res, logger, correlationId, pathname });
    }
  };
}
