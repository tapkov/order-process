import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { PROJECT_ROOT } from '../src/utils/config.js';
import { createLogger } from '../src/utils/logger.js';
import { createHttpClient } from '../src/utils/httpClient.js';
import { createCatalogService } from '../src/services/catalogService.js';
import { createOrderService } from '../src/services/orderService.js';
import { createIntegrationService } from '../src/services/integrationService.js';
import { IdempotencyStore } from '../src/utils/idempotencyStore.js';
import { createOrderController } from '../src/controllers/orderController.js';
import { createApp } from '../src/app.js';
import { createCatalogMock } from '../mocks/catalogMock.js';
import { createOrdersMock } from '../mocks/ordersMock.js';
import { listen, closeServer } from '../mocks/mockUtils.js';

const logDir = path.join(PROJECT_ROOT, 'logs', 'tests');
fs.rmSync(logDir, { recursive: true, force: true });
fs.mkdirSync(logDir, { recursive: true });

const catalogMock = createCatalogMock();
const ordersMock = createOrdersMock();
const catalogPort = await listen(catalogMock.server);
const ordersPort = await listen(ordersMock.server);

const config = {
  port: 0,
  catalogBaseUrl: `http://127.0.0.1:${catalogPort}`,
  ordersBaseUrl: `http://127.0.0.1:${ordersPort}`,
  catalogToken: 'test-catalog-token',
  ordersToken: 'test-orders-token',
  httpTimeoutMs: 400,
  httpRetries: 0,
  logDir,
  logFile: 'application.log',
  logMaxBytes: 5 * 1024 * 1024,
  logMaxFiles: 3,
  idempotencyTtlMs: 60_000,
  bodyLimitBytes: 100 * 1024,
  publicDir: path.join(PROJECT_ROOT, 'public')
};

const logger = createLogger({
  dir: config.logDir,
  fileName: config.logFile,
  maxBytes: config.logMaxBytes,
  maxFiles: config.logMaxFiles
});

const reconciliation = createLogger({
  dir: config.logDir,
  fileName: 'reconciliation.log',
  maxBytes: config.logMaxBytes,
  maxFiles: config.logMaxFiles
});

const catalog = createCatalogService({
  client: createHttpClient({
    service: 'catalog',
    baseUrl: config.catalogBaseUrl,
    timeoutMs: config.httpTimeoutMs,
    retries: config.httpRetries,
    token: config.catalogToken,
    logger
  })
});

const orders = createOrderService({
  client: createHttpClient({
    service: 'orders',
    baseUrl: config.ordersBaseUrl,
    timeoutMs: config.httpTimeoutMs,
    retries: config.httpRetries,
    token: config.ordersToken,
    logger
  })
});

const idempotency = new IdempotencyStore({ ttlMs: config.idempotencyTtlMs });

const integration = createIntegrationService({
  catalog,
  orders,
  logger,
  reconciliation,
  idempotency
});

const orderController = createOrderController({
  integration,
  logger,
  bodyLimitBytes: config.bodyLimitBytes
});

const appServer = http.createServer(createApp({ config, logger, orderController }));
const appPort = await listen(appServer);
const baseUrl = `http://127.0.0.1:${appPort}`;

const results = [];

function validOrder(overrides = {}) {
  return {
    productId: '1001',
    quantity: 2,
    customer: {
      name: 'Иван Иванов',
      contact: 'ivan@example.com'
    },
    ...overrides
  };
}

async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const text = await response.text();
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  return { status: response.status, data, text, headers: response.headers };
}

function productStock(productId) {
  return catalogMock.getState().products.find((product) => product.id === productId)?.stock;
}

async function runTest(id, name, fn) {
  catalogMock.reset();
  ordersMock.reset();

  try {
    const details = await fn();
    results.push({ id, name, status: 'Пройден', details: details || '—' });
    console.log(`[PASS] ${id}  ${name} — ${details || ''}`);
  } catch (error) {
    results.push({ id, name, status: 'Не пройден', details: error.message });
    console.log(`[FAIL] ${id}  ${name} — ${error.message}`);
  }
}

console.log('Испытания интеграционного модуля\n');

await runTest('TC-01', 'Успешный заказ', async () => {
  const response = await api('/api/orders', { method: 'POST', body: validOrder() });

  assert.equal(response.status, 201);
  assert.equal(response.data?.success, true);

  const orderId = response.data?.order?.id;
  assert.match(orderId, /^ORD-\d+$/);
  assert.equal(response.data.order.status, 'created');
  assert.equal(response.data.order.remainingStock, 13);
  assert.equal(productStock('1001'), 13);

  const state = ordersMock.getState();
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].status, 'created');

  return `201, ${orderId}, остаток 15 → 13`;
});

await runTest('TC-02', 'Товар не найден', async () => {
  const response = await api('/api/orders', {
    method: 'POST',
    body: validOrder({ productId: '9999' })
  });

  assert.equal(response.status, 404);
  assert.equal(response.data?.error?.code, 'PRODUCT_NOT_FOUND');
  assert.equal(productStock('1001'), 15);
  assert.equal(ordersMock.getState().orders.length, 0);

  return '404 PRODUCT_NOT_FOUND, заказ не создан, остаток не изменён';
});

await runTest('TC-03', 'Недостаточно товара', async () => {
  const response = await api('/api/orders', {
    method: 'POST',
    body: validOrder({ productId: '1002', quantity: 5 })
  });

  assert.equal(response.status, 409);
  assert.equal(response.data?.error?.code, 'INSUFFICIENT_STOCK');
  assert.equal(productStock('1002'), 3);
  assert.equal(ordersMock.getState().orders.length, 0);

  return '409 INSUFFICIENT_STOCK, заказ не создан, остаток 3';
});

await runTest('TC-04', 'Каталог недоступен', async () => {
  catalogMock.setFailMode('timeout');
  const startedAt = Date.now();
  const response = await api('/api/orders', { method: 'POST', body: validOrder() });
  const elapsed = Date.now() - startedAt;

  assert.equal(response.status, 503);
  assert.equal(response.data?.error?.code, 'UPSTREAM_UNAVAILABLE');
  assert.ok(elapsed < 3000, `запрос завершился за ${elapsed} мс`);
  assert.equal(ordersMock.getState().orders.length, 0);

  return `503 UPSTREAM_UNAVAILABLE по тайм-ауту (${elapsed} мс), заказ не создан`;
});

await runTest('TC-05', 'Ошибка сервиса заказов', async () => {
  ordersMock.setFailMode('error500');
  const response = await api('/api/orders', { method: 'POST', body: validOrder() });

  assert.equal(response.status, 502);
  assert.equal(response.data?.error?.code, 'UPSTREAM_ERROR');
  assert.equal(productStock('1001'), 15);
  assert.equal(ordersMock.getState().orders.length, 0);

  return '502 UPSTREAM_ERROR, остаток не изменён';
});

await runTest('TC-06', 'Пустой productId', async () => {
  const response = await api('/api/orders', {
    method: 'POST',
    body: validOrder({ productId: '' })
  });

  assert.equal(response.status, 400);
  assert.equal(response.data?.error?.code, 'VALIDATION_ERROR');

  const state = catalogMock.getState();
  assert.equal(state.calls.getProduct, 0);
  assert.equal(state.calls.reserve, 0);
  assert.equal(ordersMock.getState().calls.create, 0);

  return '400 VALIDATION_ERROR, внешние сервисы не вызваны';
});

await runTest('TC-07', 'Неположительное количество', async () => {
  for (const quantity of [-2, 0]) {
    const response = await api('/api/orders', {
      method: 'POST',
      body: validOrder({ quantity })
    });

    assert.equal(response.status, 400);
    assert.equal(response.data?.error?.code, 'VALIDATION_ERROR');
  }

  assert.equal(ordersMock.getState().orders.length, 0);
  return '400 для quantity = -2 и 0, заказ не создан';
});

await runTest('TC-08', 'Нет данных покупателя', async () => {
  const noCustomer = validOrder();
  delete noCustomer.customer;

  const cases = [
    noCustomer,
    validOrder({ customer: { name: '   ', contact: 'ivan@example.com' } }),
    validOrder({ customer: { name: 'Иван Иванов', contact: 'abc' } })
  ];

  for (const body of cases) {
    const response = await api('/api/orders', { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.equal(response.data?.error?.code, 'VALIDATION_ERROR');
  }

  assert.equal(ordersMock.getState().orders.length, 0);
  return '400 при отсутствии customer, пустом имени и некорректном контакте';
});

await runTest('TC-09a', 'Ошибка списания остатка — компенсация', async () => {
  catalogMock.setFailMode('reservation_fail');
  const response = await api('/api/orders', { method: 'POST', body: validOrder() });

  assert.equal(response.status, 502);
  assert.equal(response.data?.error?.code, 'STOCK_UPDATE_FAILED');
  assert.equal(response.data?.error?.details?.compensated, true);

  const state = ordersMock.getState();
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].status, 'cancelled');
  assert.equal(productStock('1001'), 15);

  return '502 STOCK_UPDATE_FAILED, заказ отменён, остаток 15';
});

await runTest('TC-09b', 'Ошибка списания и ошибка компенсации', async () => {
  catalogMock.setFailMode('reservation_fail');
  ordersMock.setFailMode('cancel_fail');
  const response = await api('/api/orders', { method: 'POST', body: validOrder() });

  assert.equal(response.status, 202);
  assert.equal(response.data?.error?.code, 'ORDER_PENDING_RECONCILIATION');

  const orderId = response.data?.error?.orderId;
  assert.match(orderId, /^ORD-\d+$/);

  const state = ordersMock.getState();
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].status, 'created');

  const reconciliationLog = fs.readFileSync(path.join(logDir, 'reconciliation.log'), 'utf8');
  assert.ok(reconciliationLog.includes(orderId), 'в журнале согласования нет номера заказа');
  assert.ok(reconciliationLog.includes('order_pending_reconciliation'));

  return `202 ORDER_PENDING_RECONCILIATION, ${orderId} зафиксирован для повторной обработки`;
});

await runTest('TC-10', 'Логирование', async () => {
  await api('/api/orders', { method: 'POST', body: validOrder({ quantity: 1 }) });
  await api('/api/orders', {
    method: 'POST',
    body: validOrder({ productId: '9999' })
  });

  const logText = fs.readFileSync(path.join(logDir, 'application.log'), 'utf8');
  const records = logText
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  const upstreamCalls = records.filter((record) => record.event === 'upstream_call');
  assert.ok(upstreamCalls.length >= 3, 'недостаточно записей о внешних вызовах');

  for (const service of ['catalog', 'orders']) {
    assert.ok(
      upstreamCalls.some((record) => record.service === service),
      `нет записей по сервису ${service}`
    );
  }

  for (const record of upstreamCalls) {
    assert.equal(typeof record.durationMs, 'number');
    assert.equal(typeof record.status, 'number');
    assert.ok(record.method);
    assert.ok(record.path);
  }

  assert.ok(logText.includes('i***@example.com'), 'контакт не замаскирован');
  assert.ok(!logText.includes('ivan@example.com'), 'в лог попал полный email');
  assert.ok(!logText.includes('Иван Иванов'), 'в лог попало полное имя');
  assert.ok(!logText.includes('test-catalog-token'), 'в лог попал токен каталога');
  assert.ok(!logText.includes('test-orders-token'), 'в лог попал токен сервиса заказов');

  return `записей upstream_call: ${upstreamCalls.length}, секреты и персональные данные замаскированы`;
});

await runTest('TC-11', 'Повтор запроса с Idempotency-Key', async () => {
  const key = `tc11-${Date.now()}`;
  const headers = { 'idempotency-key': key };

  const first = await api('/api/orders', { method: 'POST', body: validOrder(), headers });
  const second = await api('/api/orders', { method: 'POST', body: validOrder(), headers });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(first.data?.order?.id, second.data?.order?.id);
  assert.equal(second.headers.get('idempotent-replay'), 'true');
  assert.equal(ordersMock.getState().orders.length, 1);
  assert.equal(productStock('1001'), 13);

  const conflict = await api('/api/orders', {
    method: 'POST',
    body: validOrder({ quantity: 3 }),
    headers
  });

  assert.equal(conflict.status, 409);
  assert.equal(conflict.data?.error?.code, 'IDEMPOTENCY_CONFLICT');

  return `дубликат не создан (${first.data.order.id}), остаток списан один раз; конфликт ключа — 409`;
});

await runTest('TC-12', 'Параллельное списание последнего товара', async () => {
  const body = validOrder({ productId: '1004', quantity: 1 });
  const [first, second] = await Promise.all([
    api('/api/orders', { method: 'POST', body }),
    api('/api/orders', { method: 'POST', body })
  ]);

  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(productStock('1004'), 0);

  const state = ordersMock.getState();
  const cancelled = state.orders.filter((order) => order.status === 'cancelled').length;

  return `статусы ${statuses.join(' / ')}, остаток 0 (не отрицательный), отменённых заказов: ${cancelled}`;
});

const passed = results.filter((result) => result.status === 'Пройден').length;
const total = results.length;
const generatedAt = new Date().toISOString();

const reportRows = results
  .map(
    (result) =>
      `| ${result.id} | ${result.name} | ${String(result.details).replaceAll('|', '\\|').replaceAll('\n', ' ')} | ${result.status} |`
  )
  .join('\n');

const report = `# Результаты испытаний

Проект: Интегратор каталога и заказов (прототип).
Дата запуска: ${generatedAt}.
Окружение: Node.js ${process.version}, ${process.platform}.
Итог: пройдено ${passed} из ${total}.

| ID | Проверка | Фактический результат | Статус |
| --- | --- | --- | --- |
${reportRows}

Отчёт сформирован автоматически командой \`npm test\` по сценариям документа
«05_Программа_и_методика_испытаний».
`;

fs.mkdirSync(path.join(PROJECT_ROOT, 'docs'), { recursive: true });
fs.writeFileSync(path.join(PROJECT_ROOT, 'docs', 'test-results.md'), report, 'utf8');
fs.writeFileSync(
  path.join(logDir, 'test-results.json'),
  `${JSON.stringify({ generatedAt, node: process.version, passed, total, results }, null, 2)}\n`,
  'utf8'
);

console.log(`\nИтог: пройдено ${passed} из ${total}.`);
console.log(`Отчёт: ${path.join(PROJECT_ROOT, 'docs', 'test-results.md')}`);
console.log(`Журналы испытаний: ${logDir}`);

await Promise.all([
  closeServer(appServer),
  closeServer(catalogMock.server),
  closeServer(ordersMock.server)
]);

process.exitCode = passed === total ? 0 : 1;
