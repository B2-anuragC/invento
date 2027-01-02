import {
  ArgumentsHost,
  Catch,
  ConflictException,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === 'P2002') {
      exception = new ConflictException('A resource with these unique fields already exists.');
    }
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    // The caller only sees "Internal server error", so the cause must be kept in the server log.
    if (!(exception instanceof HttpException)) {
      const path = request.url?.split('?')[0];
      this.logger.error(`${request.method} ${path} failed`, exception instanceof Error ? exception.stack : String(exception));
    }

    const errorResponse =
      exception instanceof HttpException
        ? exception.getResponse()
        : new InternalServerErrorException('Internal server error').getResponse();

    const errorBody =
      typeof errorResponse === 'object' && errorResponse !== null
        ? (errorResponse as {
            error?: { code?: string; message?: string | string[]; details?: unknown };
            message?: string | string[];
            code?: string;
            details?: unknown;
          })
        : {};

    // new HttpException('text', status) carries its message as a plain string, not an object.
    const nestedMessage =
      (typeof errorResponse === 'string' && errorResponse.trim() ? errorResponse : undefined) ??
      errorBody.error?.message ??
      errorBody.message ??
      'Unexpected error';
    const details = errorBody.error?.details ?? errorBody.details;

    response.status(status).json({
      success: false,
      error: {
        code:
          status === HttpStatus.INTERNAL_SERVER_ERROR
            ? 'INTERNAL_SERVER_ERROR'
            : errorBody.error?.code ?? 'HTTP_EXCEPTION',
        message: Array.isArray(nestedMessage) ? nestedMessage.join(', ') : nestedMessage,
        details,
      },
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}
