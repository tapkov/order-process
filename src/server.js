import http from 'node:http';
import { loadEnvFile, loadConfig } from './utils/config.js';
import { createLogger } from './utils/logger.js';
import { createHttpClient } from './utils/httpClient.js';
import { createCatalogService } from './services/catalogService.js';
import { createOrderService } from './services/orderService.js';
import { createIntegrationService } from './services/integrationService.js';
import { IdempotencyStore } from './utils/idempotencyStore.js';
import { createOrderController } from './controllers/orderController.js';
import { createApp } from './app.js';

loadEnvFile();
const config = loadConfig();

const logger = createLogger({
  dir: config.logDir,
  fileName: config.logFile,
  maxBytes: config.logMaxBytes,
  maxFiles: config.logMaxFiles
});

const reconciliationLogger = createLogger({
  dir: config.logDir,
  fileName: 'reconciliation.log',
  maxBytes: config.logMaxBytes,
  maxFiles: config.logMaxFiles
});

const catalogClient = createHttpClient({
  service: 'catalog',
  baseUrl: config.catalogBaseUrl,
  timeoutMs: config.httpTimeoutMs,
  retries: config.httpRetries,
  token: config.catalogToken,
  logger
});

const ordersClient = createHttpClient({
  service: 'orders',
  baseUrl: config.ordersBaseUrl,
  timeoutMs: config.httpTimeoutMs,
  retries: config.httpRetries,
  token: config.ordersToken,
  logger
});

const catalog = createCatalogService({ client: catalogClient });
const orders = createOrderService({ client: ordersClient });
const idempotency = new IdempotencyStore({ ttlMs: config.idempotencyTtlMs });

const integration = createIntegrationService({
  catalog,
  orders,
  logger,
  reconciliation: reconciliationLogger,
  idempotency
});

const orderController = createOrderController({
  integration,
  logger,
  bodyLimitBytes: config.bodyLimitBytes
});

const app = createApp({ config, logger, orderController });
const server = http.createServer(app);

const cleanupTimer = setInterval(() => idempotency.prune(), 60_000);
cleanupTimer.unref();

server.on('error', (error) => {
  logger.error('server_error', { error: { message: error.message } });
  console.error(`[order-integration] Ошибка сервера: ${error.message}`);
  process.exitCode = 1;
});

server.listen(config.port, () => {
  logger.info('server_started', {
    port: config.port,
    catalogBaseUrl: config.catalogBaseUrl,
    ordersBaseUrl: config.ordersBaseUrl
  });

  console.log(`[order-integration] Сервер запущен: http://localhost:${config.port}`);
  console.log(`[order-integration] Каталог: ${config.catalogBaseUrl}`);
  console.log(`[order-integration] Заказы:  ${config.ordersBaseUrl}`);
  console.log(`[order-integration] Журнал:  ${logger.filePath}`);
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  logger.info('server_stopping', { signal });
  clearInterval(cleanupTimer);

  const forceExit = setTimeout(() => {
    logger.warn('server_force_exit', { signal });
    process.exit(1);
  }, 5000);
  forceExit.unref();

  server.close(() => {
    logger.info('server_stopped', { signal });
    logger.close();
    reconciliationLogger.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
