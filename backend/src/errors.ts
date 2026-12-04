export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly publicMessage: string,
    public readonly headers?: Record<string, string>,
    internalMessage?: string,
  ) {
    super(internalMessage ?? publicMessage);
    this.name = 'HttpError';
  }
}

export class UnauthorizedError extends HttpError {
  constructor(internalReason?: string) {
    super(401, 'Unauthorized', undefined, internalReason);
    this.name = 'UnauthorizedError';
  }
}

export class UsePasswordLoginError extends HttpError {
  constructor() {
    super(401, 'Use password login on this device');
    this.name = 'UsePasswordLoginError';
  }
}

export class ForbiddenError extends HttpError {
  constructor(internalReason?: string) {
    super(403, 'Forbidden', undefined, internalReason);
    this.name = 'ForbiddenError';
  }
}

export class RateLimitError extends HttpError {
  constructor(retryAfterSeconds: number, message = 'Too many requests') {
    super(429, message, { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) });
    this.name = 'RateLimitError';
  }
}
