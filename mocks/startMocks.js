import { createCatalogMock } from './catalogMock.js';
import { createOrdersMock } from './ordersMock.js';
import { listen, closeServer } from './mockUtils.js';

const catalogPort = Number(process.env.MOCK_CATALOG_PORT || 4001);
const ordersPort = Number(process.env.MOCK_ORDERS_PORT || 4002);

const catalog = createCatalogMock();
const orders = createOrdersMock();

await listen(catalog.server, catalogPort);
await listen(orders.server, ordersPort);

console.log(`[mocks] Сервис каталога:  http://localhost:${catalogPort}`);
console.log(`[mocks] Сервис заказов:  http://localhost:${ordersPort}`);
console.log('[mocks] Демо-товары: 1001 (15), 1002 (3), 1003 (0), 1004 (1)');
console.log('[mocks] Админ-пути: GET /_admin/state, POST /_admin/reset, POST /_admin/fail');
console.log(
  `[mocks] Интерфейс приложения: ${process.env.APP_URL || 'http://localhost:3000'} (запустите npm start в отдельном терминале)`
);

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.log(`[mocks] Остановка (${signal})…`);
  await Promise.all([closeServer(catalog.server), closeServer(orders.server)]);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
