const form = document.querySelector('#order-form');
const submitButton = document.querySelector('#submit-button');
const resultBox = document.querySelector('#result');
const serviceStatus = document.querySelector('#service-status');
const serviceStatusText = document.querySelector('#service-status-text');

const fields = {
  productId: document.querySelector('#productId'),
  quantity: document.querySelector('#quantity'),
  name: document.querySelector('#name'),
  contact: document.querySelector('#contact')
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+?[\d\s()-]{7,20}$/;

let busy = false;
let idempotencyKey = null;

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function setResult(state, title, text, details = null) {
  resultBox.dataset.state = state;

  let html = `<span class="result-title">${escapeHtml(title)}</span>`;
  html += `<span class="result-text">${text}</span>`;

  if (details && Object.keys(details).length > 0) {
    html += '<dl class="result-details">';
    for (const [label, value] of Object.entries(details)) {
      html += `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`;
    }
    html += '</dl>';
  }

  resultBox.innerHTML = html;
}

function clearErrors() {
  for (const [key, input] of Object.entries(fields)) {
    input.removeAttribute('aria-invalid');
    const errorBox = document.querySelector(`[data-error-for="${key}"]`);
    if (errorBox) {
      errorBox.textContent = '';
    }
  }
}

function showErrors(errors) {
  for (const [key, message] of Object.entries(errors)) {
    const input = fields[key];
    if (input) {
      input.setAttribute('aria-invalid', 'true');
    }
    const errorBox = document.querySelector(`[data-error-for="${key}"]`);
    if (errorBox) {
      errorBox.textContent = message;
    }
  }

  const firstKey = Object.keys(errors)[0];
  fields[firstKey]?.focus();
}

function validateForm() {
  const errors = {};

  const productId = fields.productId.value.trim();
  if (!productId) {
    errors.productId = 'Укажите идентификатор товара';
  } else if (productId.length > 64) {
    errors.productId = 'Не более 64 символов';
  }

  const quantityRaw = fields.quantity.value.trim();
  const quantity = Number(quantityRaw);
  if (!quantityRaw || !Number.isInteger(quantity)) {
    errors.quantity = 'Введите целое число';
  } else if (quantity <= 0) {
    errors.quantity = 'Количество должно быть больше нуля';
  } else if (quantity > 1_000_000) {
    errors.quantity = 'Слишком большое количество';
  }

  const name = fields.name.value.trim();
  if (!name) {
    errors.name = 'Укажите имя покупателя';
  }

  const contact = fields.contact.value.trim();
  if (!contact) {
    errors.contact = 'Укажите контактные данные';
  } else if (!EMAIL_PATTERN.test(contact) && !PHONE_PATTERN.test(contact)) {
    errors.contact = 'Укажите email или номер телефона';
  }

  return {
    errors,
    data: {
      productId,
      quantity,
      customer: { name, contact }
    }
  };
}

function setBusy(value) {
  busy = value;
  submitButton.disabled = value;
  submitButton.textContent = value ? 'Оформление…' : 'Оформить заказ';
}

function updateDemoStock(productId, remainingStock) {
  if (remainingStock === undefined || remainingStock === null) {
    return;
  }

  const button = document.querySelector(
    `.product[data-product-id="${CSS.escape(String(productId))}"]`
  );

  if (!button) {
    return;
  }

  const stockValue = Number(remainingStock);

  if (!Number.isFinite(stockValue)) {
    return;
  }

  button.dataset.stock = String(stockValue);

  const stockLabel = button.querySelector('.stock');

  if (stockLabel) {
    stockLabel.textContent = `${stockValue} шт.`;
    stockLabel.classList.toggle('stock-empty', stockValue <= 0);
  }
}

function getOrCreateIdempotencyKey() {
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID();
  }
  return idempotencyKey;
}

function errorDetails(payload, requestId) {
  const details = {};

  if (payload?.error?.code) {
    details['Код ошибки'] = `<code>${escapeHtml(payload.error.code)}</code>`;
  }

  if (requestId) {
    details['Идентификатор обращения'] = `<code>${escapeHtml(requestId)}</code>`;
  }

  return details;
}

function describeError(payload, fallback) {
  const message = payload?.error?.message || fallback;

  if (Array.isArray(payload?.error?.details) && payload.error.details.length > 0) {
    return payload.error.details
      .map((item) => escapeHtml(item.message || String(item)))
      .join('<br />');
  }

  return escapeHtml(message);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  if (busy) {
    return;
  }

  clearErrors();
  const { errors, data } = validateForm();

  if (Object.keys(errors).length > 0) {
    showErrors(errors);
    setResult('error', 'Проверьте форму', 'Исправьте выделенные поля и отправьте запрос ещё раз.');
    return;
  }

  setBusy(true);
  setResult('processing', 'Оформление заказа', 'Запрос отправлен. Ожидайте ответа интеграционного модуля.');

  const key = getOrCreateIdempotencyKey();

  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key
      },
      body: JSON.stringify(data)
    });

    const requestId = response.headers.get('x-request-id') || '';
    let payload = null;

    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (response.status === 201 && payload?.success) {
      idempotencyKey = null;
      const order = payload.order || {};
      updateDemoStock(order.productId || data.productId, order.remainingStock);

      setResult(
        'success',
        'Заказ оформлен',
        'Заказ создан, остаток в каталоге обновлён.',
        {
          'Номер заказа': `<code>${escapeHtml(order.id || '—')}</code>`,
          Товар: escapeHtml(order.productId || data.productId),
          Количество: escapeHtml(order.quantity ?? data.quantity),
          'Остаток после списания':
            order.remainingStock === undefined ? '—' : escapeHtml(order.remainingStock)
        }
      );
      return;
    }

    if (response.status === 202) {
      idempotencyKey = null;
      const orderId = payload?.error?.orderId;

      setResult(
        'warning',
        'Заказ создан, но требует проверки',
        'Не отправляйте новый заказ. Передайте номер заказа администратору: остаток не подтверждён, операция поставлена на повторную обработку.',
        {
          'Номер заказа': orderId ? `<code>${escapeHtml(orderId)}</code>` : '—',
          'Идентификатор обращения': requestId ? `<code>${escapeHtml(requestId)}</code>` : '—'
        }
      );
      return;
    }

    if (response.status >= 500) {
      setResult(
        'error',
        'Сервис временно недоступен',
        describeError(payload, 'Внешний сервис не ответил. Повторите запрос позже — ключ идемпотентности сохранён.'),
        errorDetails(payload, requestId)
      );
      return;
    }

    idempotencyKey = null;
    setResult(
      'error',
      'Заказ не оформлен',
      describeError(payload, 'Интеграционный модуль отклонил запрос.'),
      errorDetails(payload, requestId)
    );
  } catch {
    setResult(
      'error',
      'Нет связи с модулем',
      'Не удалось связаться с интеграционным модулем. Проверьте, запущен ли сервер, и повторите попытку. Ключ идемпотентности сохранён.',
      {}
    );
  } finally {
    setBusy(false);
  }
});

for (const input of Object.values(fields)) {
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    const errorBox = document.querySelector(`[data-error-for="${input.id}"]`);
    if (errorBox) {
      errorBox.textContent = '';
    }
  });
}

document.querySelectorAll('.product').forEach((button) => {
  button.addEventListener('click', () => {
    fields.productId.value = button.dataset.productId || '';
    fields.quantity.value = '1';
    fields.productId.removeAttribute('aria-invalid');
    fields.quantity.removeAttribute('aria-invalid');

    const stock = button.dataset.stock;
    setResult(
      'idle',
      'Товар выбран',
      `ID ${escapeHtml(button.dataset.productId)} · доступно ${escapeHtml(stock)} шт. Укажите количество и данные покупателя.`
    );
    fields.quantity.focus();
    fields.quantity.select();
  });
});

async function checkHealth() {
  try {
    const response = await fetch('/api/health', { headers: { accept: 'application/json' } });

    if (!response.ok) {
      throw new Error('health_failed');
    }

    const data = await response.json();
    serviceStatus.dataset.state = 'ok';
    serviceStatusText.textContent = data.service ? 'Сервис доступен' : 'Сервис доступен';
  } catch {
    serviceStatus.dataset.state = 'down';
    serviceStatusText.textContent = 'Сервис недоступен';
  }
}

checkHealth();
setInterval(checkHealth, 30_000);
