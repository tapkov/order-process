import fs from 'node:fs';
import path from 'node:path';
import { maskPayload } from './masking.js';

const LEVEL_WEIGHT = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Файловый журнал в формате JSON Lines с ротацией.
 * Каждая запись — отдельная строка JSON, что удобно для grep и разбора.
 */
export function createLogger({
  dir,
  fileName = 'application.log',
  maxBytes = 5 * 1024 * 1024,
  maxFiles = 5,
  level = 'info',
  echo = false
} = {}) {
  if (!dir) {
    throw new Error('createLogger: не задан каталог журнала (dir)');
  }

  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  const minWeight = LEVEL_WEIGHT[level] ?? LEVEL_WEIGHT.info;
  let currentSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;

  function rotate() {
    for (let index = maxFiles; index >= 1; index -= 1) {
      const target = `${filePath}.${index}`;
      const source = index === 1 ? filePath : `${filePath}.${index - 1}`;
      if (fs.existsSync(source)) {
        fs.rmSync(target, { force: true });
        fs.renameSync(source, target);
      }
    }
    currentSize = 0;
  }

  function write(levelName, event, fields = {}) {
    if ((LEVEL_WEIGHT[levelName] ?? 0) < minWeight) {
      return;
    }

    let safeFields;
    try {
      safeFields = maskPayload(fields);
    } catch {
      safeFields = { maskingError: true };
    }

    const record = {
      ts: new Date().toISOString(),
      level: levelName,
      event,
      ...safeFields
    };

    let line;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({
        ts: record.ts,
        level: levelName,
        event,
        serializationError: true
      });
    }

    const buffer = Buffer.from(`${line}\n`, 'utf8');

    try {
      if (currentSize > 0 && currentSize + buffer.length > maxBytes) {
        rotate();
      }

      fs.appendFileSync(filePath, buffer);
      currentSize += buffer.length;
    } catch (error) {
      // Сбой журнала не должен прерывать оформление заказа.
      console.error(`[logger] Не удалось записать в ${filePath}: ${error.message}`);
    }

    if (echo) {
      const output = levelName === 'error' ? console.error : console.log;
      output(line);
    }
  }

  return {
    filePath,
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    // Записи выполняются синхронно, закрывать нечего.
    close: () => {}
  };
}
