import { HttpException, HttpStatus } from '@nestjs/common';

/** An error with a stable machine-readable code; the web app translates codes into messages. */
export class AppError extends HttpException {
  constructor(status: HttpStatus, readonly code: string, readonly details?: unknown) {
    super({ code, details }, status);
  }
}

export const Errors = {
  badRequest: (code = 'bad_request', details?: unknown) => new AppError(HttpStatus.BAD_REQUEST, code, details),
  unauthorized: (code = 'unauthorized') => new AppError(HttpStatus.UNAUTHORIZED, code),
  forbidden: (code = 'forbidden') => new AppError(HttpStatus.FORBIDDEN, code),
  notFound: (code = 'not_found') => new AppError(HttpStatus.NOT_FOUND, code),
  conflict: (code = 'conflict') => new AppError(HttpStatus.CONFLICT, code),
  tooMany: (code = 'too_many_requests') => new AppError(HttpStatus.TOO_MANY_REQUESTS, code),
};

/** PostgreSQL error code of a failed query (drizzle wraps the driver error in .cause). */
export function pgCode(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } };
  const code = err?.cause?.code ?? err?.code;
  return typeof code === 'string' ? code : undefined;
}
