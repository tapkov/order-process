import http from 'node:http';

export function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    ...headers
  });
  res.end(payload);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  const payload = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': payload.length
  });
  res.end(payload);
}

export function readJson(req, limitBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid_json'));
      }
    });

    req.on('error', reject);
  });
}

export function listen(server, port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    function onError(error) {
      reject(error);
    }

    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
}

export function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

/**
 * Имитация «зависшего» сервиса: ответ приходит позже тайм-аута клиента.
 */
export function hang(res, delayMs = 30_000) {
  const timer = setTimeout(() => {
    if (!res.writableEnded) {
      try {
        sendJson(res, 503, { code: 'SERVICE_UNAVAILABLE' });
      } catch {
        // соединение уже закрыто клиентом
      }
    }
  }, delayMs);

  timer.unref?.();
}

export function createHttpMockServer(handler) {
  return http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { code: 'MOCK_ERROR', message: error.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
}
