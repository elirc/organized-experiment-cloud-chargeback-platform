/**
 * What this file does: Centralizes HTTP-safe error classes so services can throw domain errors and routes can map them consistently.
 * What calls it: Middleware and route handlers throughout `src/app/api/**/route.ts`.
 * What it calls: Native `Error` only.
 * Junior pitfall: Throwing generic errors from services, which makes API responses inconsistent and hard to monitor.
 */
export class AppError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = "APP_ERROR") {
    super(message);
    // ⚠️ SENIOR NOTE: stable machine-readable error codes are critical for client retries and observability dashboards.
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized") {
    super(message, 401, "UNAUTHORIZED");
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Forbidden") {
    super(message, 403, "FORBIDDEN");
  }
}

export class ValidationError extends AppError {
  constructor(message = "Invalid request payload") {
    super(message, 422, "VALIDATION_ERROR");
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found") {
    super(message, 404, "NOT_FOUND");
  }
}

export class ConflictError extends AppError {
  constructor(message = "Conflict") {
    super(message, 409, "CONFLICT");
  }
}
