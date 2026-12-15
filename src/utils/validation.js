import { AppError } from './errors.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+?[\d\s()-]{7,20}$/;

const MAX_PRODUCT_ID_LENGTH = 64;
const MAX_QUANTITY = 1_000_000;
const MAX_NAME_LENGTH = 100;
const MAX_CONTACT_LENGTH = 120;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Проверяет и нормализует входные данные заказа.
 * Бросает AppError(400, VALIDATION_ERROR) со списком ошибок по полям.
 */
export function validateOrderRequest(input) {
  if (!isPlainObject(input)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Тело запроса должно быть JSON-объектом');
  }

  const errors = [];

  let productId = '';
  if (typeof input.productId === 'string') {
    productId = input.productId.trim();
  } else if (typeof input.productId === 'number' && Number.isFinite(input.productId)) {
    productId = String(input.productId);
  }

  if (!productId) {
    errors.push({ field: 'productId', message: 'Обязательное поле: идентификатор товара' });
  } else if (productId.length > MAX_PRODUCT_ID_LENGTH) {
    errors.push({
      field: 'productId',
      message: `Идентификатор товара не должен превышать ${MAX_PRODUCT_ID_LENGTH} символов`
    });
  }

  const quantity = input.quantity;
  if (!Number.isInteger(quantity)) {
    errors.push({ field: 'quantity', message: 'Количество должно быть целым числом' });
  } else if (quantity <= 0) {
    errors.push({ field: 'quantity', message: 'Количество должно быть больше нуля' });
  } else if (quantity > MAX_QUANTITY) {
    errors.push({ field: 'quantity', message: `Количество не должно превышать ${MAX_QUANTITY}` });
  }

  const customer = input.customer;
  let customerName = '';
  let customerContact = '';

  if (!isPlainObject(customer)) {
    errors.push({ field: 'customer', message: 'Обязательное поле: данные покупателя' });
  } else {
    if (typeof customer.name === 'string') {
      customerName = customer.name.trim();
    }

    if (!customerName) {
      errors.push({ field: 'customer.name', message: 'Обязательное поле: имя покупателя' });
    } else if (customerName.length > MAX_NAME_LENGTH) {
      errors.push({
        field: 'customer.name',
        message: `Имя не должно превышать ${MAX_NAME_LENGTH} символов`
      });
    }

    if (typeof customer.contact === 'string') {
      customerContact = customer.contact.trim();
    }

    if (!customerContact) {
      errors.push({ field: 'customer.contact', message: 'Обязательное поле: контактные данные' });
    } else if (customerContact.length > MAX_CONTACT_LENGTH) {
      errors.push({
        field: 'customer.contact',
        message: `Контакт не должен превышать ${MAX_CONTACT_LENGTH} символов`
      });
    } else if (!EMAIL_PATTERN.test(customerContact) && !PHONE_PATTERN.test(customerContact)) {
      errors.push({
        field: 'customer.contact',
        message: 'Контакт должен быть адресом электронной почты или номером телефона'
      });
    }
  }

  if (errors.length > 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Некорректные данные заказа', errors);
  }

  return {
    productId,
    quantity,
    customer: {
      name: customerName,
      contact: customerContact
    }
  };
}

/**
 * Проверяет заголовок Idempotency-Key.
 * Возвращает null, если заголовок не передан.
 */
export function normalizeIdempotencyKey(headerValue) {
  if (headerValue === undefined || headerValue === null) {
    return null;
  }

  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const key = String(raw).trim();

  if (!key) {
    return null;
  }

  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Некорректный заголовок Idempotency-Key',
      [{ field: 'Idempotency-Key', message: 'Допустимы символы A-Z, a-z, 0-9, ".", "_", ":", "-"; длина до 128' }]
    );
  }

  return key;
}
