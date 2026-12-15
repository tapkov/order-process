import crypto from 'node:crypto';

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/**
 * Хранилище ключей идемпотентности в памяти процесса.
 *
 * Ограничение прототипа: при перезапуске модуля ключи теряются,
 * а при нескольких экземплярах приложения хранилище не разделяется.
 */
export class IdempotencyStore {
  constructor({ ttlMs = 24 * 60 * 60 * 1000, maxEntries = 10_000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.entries = new Map();
  }

  fingerprint(payload) {
    return crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
  }

  begin(key, fingerprint) {
    this.prune();

    const entry = this.entries.get(key);

    if (!entry) {
      this.entries.set(key, {
        state: 'in_progress',
        fingerprint,
        createdAt: this.now()
      });
      return { state: 'started' };
    }

    if (entry.state === 'in_progress') {
      return { state: 'in_progress' };
    }

    if (entry.fingerprint !== fingerprint) {
      return { state: 'conflict' };
    }

    return { state: 'completed', status: entry.status, body: entry.body };
  }

  complete(key, { status, body }) {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }

    entry.state = 'completed';
    entry.status = status;
    entry.body = body;
    entry.completedAt = this.now();
  }

  release(key) {
    this.entries.delete(key);
  }

  prune() {
    const now = this.now();

    for (const [key, entry] of this.entries) {
      const timestamp = entry.completedAt ?? entry.createdAt;
      if (now - timestamp > this.ttlMs) {
        this.entries.delete(key);
      }
    }

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
    }
  }
}
