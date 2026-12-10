import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ThrottlerException } from '@nestjs/throttler';
import { AppError } from './errors';
import { requestContext } from './request-context';

interface PgError { code?: string; constraint?: string }

/** Uniform error body: { error: { code, message?, details? }, requestId }. Internal details never leak. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const requestId = requestContext.getStore()?.requestId;
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: { code: string; details?: unknown } = { code: 'internal_error' };

    const pg = unwrapPgError(exception);
    if (exception instanceof AppError) {
      status = exception.getStatus();
      body = { code: exception.code, details: exception.details };
    } else if (exception instanceof ThrottlerException) {
      status = HttpStatus.TOO_MANY_REQUESTS;
      body = { code: 'too_many_requests' };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      body = { code: status === 404 ? 'not_found' : status === 413 ? 'payload_too_large' : 'http_error' };
    } else if (pg?.code === '23505') {
      status = HttpStatus.CONFLICT;
      body = { code: 'already_exists', details: { constraint: pg.constraint } };
    } else if (pg?.code === '23503') {
      status = HttpStatus.BAD_REQUEST;
      body = { code: 'invalid_reference' };
    } else if (pg?.code === '22P02') {
      status = HttpStatus.BAD_REQUEST;
      body = { code: 'invalid_input' };
    }

    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception), { requestId });
    res.status(status).json({ error: body, requestId });
  }
}

function unwrapPgError(e: unknown): PgError | undefined {
  // drizzle wraps driver errors; the pg error is in .cause
  let cur: unknown = e;
  for (let i = 0; i < 3 && cur && typeof cur === 'object'; i++) {
    const c = cur as PgError & { cause?: unknown };
    if (typeof c.code === 'string' && /^[0-9A-Z]{5}$/.test(c.code)) return c;
    cur = c.cause;
  }
  return undefined;
}
