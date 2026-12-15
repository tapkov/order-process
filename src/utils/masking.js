/**
 * Маскирование данных перед записью в журнал.
 *
 * Правила:
 *  - секреты (пароли, токены, ключи, cookie) заменяются на "***";
 *  - контактные данные покупателя маскируются частично;
 *  - имя покупателя маскируется, если ключ находится внутри объекта customer;
 *  - длинные строки и глубокие структуры обрезаются.
 */

const SECRET_KEY_PATTERN = /(password|passwd|secret|token|authorization|api[-_]?key|cookie)/i;
const CONTACT_KEY_PATTERN = /^(contact|contactinfo|email|phone|phonenumber|telephone|mobile)$/i;
const NAME_KEY_PATTERN = /^(name|fullname|customername|firstname|lastname)$/i;
const CUSTOMER_PATH_PATTERN = /(customer|buyer|user)/i;

const MAX_STRING_LENGTH = 1200;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 60;
const MAX_DEPTH = 6;

function maskContact(value) {
  const text = String(value);

  if (text.includes('@')) {
    const atIndex = text.indexOf('@');
    const local = text.slice(0, atIndex);
    const domain = text.slice(atIndex + 1);
    return `${local.slice(0, 1)}***@${domain}`;
  }

  const digits = text.replace(/\D/g, '');
  if (digits.length >= 4) {
    return `***${digits.slice(-4)}`;
  }

  return '***';
}

function maskName(value) {
  return String(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1)}***`)
    .join(' ');
}

function truncateString(value) {
  if (value.length <= MAX_STRING_LENGTH) {
    return value;
  }
  return `${value.slice(0, MAX_STRING_LENGTH)}…[обрезано]`;
}

function maskError(error) {
  return {
    name: error.name,
    message: truncateString(String(error.message ?? '')),
    ...(error.stack ? { stack: truncateString(String(error.stack)) } : {})
  };
}

/**
 * @param {unknown} value - произвольное значение
 * @param {string[]} path - путь ключей до текущего значения
 * @param {WeakSet<object>} seen - защита от циклических ссылок
 */
export function maskPayload(value, path = [], seen = new WeakSet()) {
  if (value === null || value === undefined) {
    return value;
  }

  if (value instanceof Error) {
    return maskError(value);
  }

  if (typeof value === 'string') {
    return truncateString(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[циклическая ссылка]';
  }

  if (path.length >= MAX_DEPTH) {
    return '[глубина структуры ограничена]';
  }

  seen.add(value);

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => maskPayload(item, path, seen));
    if (value.length > MAX_ARRAY_ITEMS) {
      items.push(`…[ещё ${value.length - MAX_ARRAY_ITEMS} элементов]`);
    }
    return items;
  }

  const result = {};
  const entries = Object.entries(value).slice(0, MAX_OBJECT_KEYS);
  const insideCustomer = path.some((key) => CUSTOMER_PATH_PATTERN.test(key));

  for (const [key, item] of entries) {
    if (SECRET_KEY_PATTERN.test(key)) {
      result[key] = '***';
      continue;
    }

    if (CONTACT_KEY_PATTERN.test(key) && (typeof item === 'string' || typeof item === 'number')) {
      result[key] = maskContact(item);
      continue;
    }

    if (NAME_KEY_PATTERN.test(key) && insideCustomer && typeof item === 'string') {
      result[key] = maskName(item);
      continue;
    }

    result[key] = maskPayload(item, [...path, key], seen);
  }

  if (Object.keys(value).length > MAX_OBJECT_KEYS) {
    result.__truncated = true;
  }

  return result;
}
