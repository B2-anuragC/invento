import { BadRequestException, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from './http-exception.filter.js';

function run(exception: unknown) {
  let status = 0;
  let body: { error: { code: string; message: string } } | undefined;
  const response = { status: (code: number) => { status = code; return { json: (value: typeof body) => { body = value; } }; } };
  const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ url: '/api/test' }) }) };
  new HttpExceptionFilter().catch(exception, host as never);
  return { status, body: body! };
}

describe('HttpExceptionFilter', () => {
  it('keeps the message of an exception created with a plain string', () => {
    const { status, body } = run(new HttpException('Too many attempts. Wait a few minutes and try again. (about 12 minutes)', HttpStatus.TOO_MANY_REQUESTS));
    expect(status).toBe(429);
    expect(body.error.message).toBe('Too many attempts. Wait a few minutes and try again. (about 12 minutes)');
  });

  it('keeps the message of a standard exception', () => {
    expect(run(new BadRequestException('Name is required.')).body.error.message).toBe('Name is required.');
  });

  it('logs the cause of an unknown error, and nothing for an expected refusal', () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    run(new BadRequestException('Name is required.'));
    expect(log).not.toHaveBeenCalled();
    run(new Error('transaction timed out'));
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0][1])).toContain('transaction timed out');
    log.mockRestore();
  });

  it('hides the details of an unknown error', () => {
    const { status, body } = run(new Error('database password is wrong'));
    expect(status).toBe(500);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(body.error.message).toBe('Internal server error');
  });
});
