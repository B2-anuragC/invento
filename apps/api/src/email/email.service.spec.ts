import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { codeEmail, EMAIL_NOT_SET_UP_MESSAGE, EmailService, BREVO_ENDPOINT, parseSender } from './email.service.js';

const message = codeEmail({ to: 'owner@example.com', name: 'Owner <b>', code: '042137', purpose: 'RESET_PASSWORD', minutes: 15 });

describe('EmailService', () => {
  const service = (env: Record<string, string>, fetch = vi.fn(async () => new Response('{"messageId":"<m1@smtp-relay.mailin.fr>"}', { status: 201 }))) => {
    const email = new EmailService(new ConfigService(env));
    email.fetch = fetch as never;
    return { email, fetch };
  };

  it('posts the message to Brevo with the key and sender', async () => {
    const { email, fetch } = service({ BREVO_API_KEY: 'xkeysib-test', BREVO_EMAIL_FROM: 'Invento <no-reply@invento.test>', NODE_ENV: 'production' });
    await email.send(message);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(BREVO_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'api-key': 'xkeysib-test', accept: 'application/json', 'content-type': 'application/json' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({ sender: { name: 'Invento', email: 'no-reply@invento.test' }, to: [{ email: 'owner@example.com' }], subject: message.subject, htmlContent: message.html, textContent: message.text });
  });

  it('turns a Brevo refusal or network failure into a 503', async () => {
    const refused = service({ BREVO_API_KEY: 'xkeysib-test', BREVO_EMAIL_FROM: 'a@b.test' }, vi.fn(async () => new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 })));
    await expect(refused.email.send(message)).rejects.toBeInstanceOf(ServiceUnavailableException);
    const down = service({ BREVO_API_KEY: 'xkeysib-test', BREVO_EMAIL_FROM: 'a@b.test' }, vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(down.email.send(message)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('refuses in production without a key, and never calls Brevo', async () => {
    const { email, fetch } = service({ NODE_ENV: 'production', BREVO_EMAIL_FROM: 'a@b.test' });
    expect(email.configured).toBe(false);
    expect(() => email.ensureAvailable()).toThrow(EMAIL_NOT_SET_UP_MESSAGE);
    await expect(email.send(message)).rejects.toThrow(EMAIL_NOT_SET_UP_MESSAGE);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('prints the email to the console in development without a key', async () => {
    const { email, fetch } = service({ NODE_ENV: 'development' });
    const warn = vi.spyOn((email as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    await email.send(message);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][0]).toContain('042137');
  });
});

describe('parseSender', () => {
  it('reads a plain address or one with a name, and refuses anything else', () => {
    expect(parseSender('codes@gmail.com')).toEqual({ name: 'Invento', email: 'codes@gmail.com' });
    expect(parseSender(' "Invento Shop" <codes@gmail.com> ')).toEqual({ name: 'Invento Shop', email: 'codes@gmail.com' });
    expect(parseSender('')).toBeNull();
    expect(parseSender('Invento')).toBeNull();
    expect(new EmailService(new ConfigService({ BREVO_API_KEY: 'k', BREVO_EMAIL_FROM: 'not an email' })).configured).toBe(false);
  });
});

describe('codeEmail', () => {
  it('carries the code, purpose, expiry and an ignore note, with the name escaped', () => {
    expect(message.subject).toContain('password reset');
    for (const part of [message.text, message.html]) {
      expect(part).toContain('042137');
      expect(part).toContain('15 minutes');
      expect(part).toContain('ignore this email');
    }
    expect(message.html).toContain('Owner &lt;b&gt;');
    expect(message.html).not.toContain('<b>');
    expect(codeEmail({ to: 'x@y.z', name: '', code: '111111', purpose: 'VERIFY_EMAIL', minutes: 15 }).subject).toContain('verification');
  });
});
