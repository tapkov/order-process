import { AppError } from './errors.js';

/**
 * Читает тело запроса с ограничением размера.
 */
export function readBody(req, limitBytes = 100 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;

    req.on('data', (chunk) => {
      if (rejected) {
        return;
      }

      size += chunk.length;

      if (size > limitBytes) {
        rejected = true;
        chunks.length = 0;
        reject(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Размер тела запроса превышен'));
        return;
      }

      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!rejected) {
        resolve(Buffer.concat(chunks));
      }
    });

    req.on('error', (error) => {
      if (!rejected) {
        rejected = true;
        reject(new AppError(400, 'REQUEST_ERROR', 'Не удалось прочитать тело запроса', {
          reason: error.message
        }));
      }
    });
  });
}

export function parseJsonBody(buffer) {
  if (!buffer || buffer.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Тело запроса пустое');
  }

  let text = buffer.toString('utf8');

  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный JSON в теле запроса');
  }
}

export function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');

  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    ...headers
  });

  res.end(payload);
}
