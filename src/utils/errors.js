/**
 * Прикладная ошибка с HTTP-статусом и машиночитаемым кодом.
 * Используется всеми слоями модуля, чтобы контроллер мог вернуть
 * единообразный JSON-ответ.
 */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details })
    };
  }
}

export function appError(status, code, message, details) {
  return new AppError(status, code, message, details);
}
