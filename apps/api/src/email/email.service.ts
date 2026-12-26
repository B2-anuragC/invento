// Sends email from the server through Brevo's transactional email API
// (https://developers.brevo.com/reference/sendtransacemail) with global fetch, so
// no SDK is needed. The app never sends email and never sees the key.
// BREVO_API_KEY is the key; BREVO_EMAIL_FROM is a sender address verified in Brevo,
// either "you@example.com" or "Invento <you@example.com>". Without both, the
// message is printed to the console outside production (local development
// works), and refused with 503 in production.
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const SEND_TIMEOUT_MS = 10_000;
const DEFAULT_SENDER_NAME = 'Invento';
export const EMAIL_NOT_SET_UP_MESSAGE = 'Email is not set up on this server.';

/** "Name <a@b.c>" or "a@b.c" → Brevo's sender; null when it is not an email address. */
export function parseSender(value: string): { name: string; email: string } | null {
  const match = /^\s*(?:(.*?)\s*<\s*([^<>\s]+@[^<>\s]+\.[^<>\s]+)\s*>|([^<>\s]+@[^<>\s]+\.[^<>\s]+))\s*$/.exec(value);
  if (!match) return null;
  const name = (match[1] ?? '').replace(/^"|"$/g, '').trim();
  return { name: name || DEFAULT_SENDER_NAME, email: (match[2] ?? match[3])! };
}

export type EmailMessage = { to: string; subject: string; text: string; html: string };

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  /** The HTTP client; tests replace it. */
  fetch: typeof fetch = (...args) => globalThis.fetch(...args);

  constructor(private readonly config: ConfigService) {}

  private get apiKey() { return this.config.get<string>('BREVO_API_KEY')?.trim() || ''; }
  private get sender() { return parseSender(this.config.get<string>('BREVO_EMAIL_FROM') ?? ''); }
  private get production() { return this.config.get<string>('NODE_ENV') === 'production'; }

  /** True when emails really go out. */
  get configured() { return Boolean(this.apiKey && this.sender); }

  /** Refuses (503) in production when email is not set up; a no-op otherwise. Call before doing work that ends in an email. */
  ensureAvailable() {
    if (!this.configured && this.production) throw new ServiceUnavailableException(EMAIL_NOT_SET_UP_MESSAGE);
  }

  async send(message: EmailMessage): Promise<void> {
    if (!this.configured) {
      this.ensureAvailable();
      // Development only (ensureAvailable throws in production): the code is shown so sign-up and reset can be tried locally.
      this.logger.warn(`Email not sent (set BREVO_API_KEY and BREVO_EMAIL_FROM to send it). To: ${message.to} | ${message.subject}\n${message.text}`);
      return;
    }
    let response: Response;
    try {
      response = await this.fetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: { 'api-key': this.apiKey, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ sender: this.sender, to: [{ email: message.to }], subject: message.subject, htmlContent: message.html, textContent: message.text }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(`Brevo request failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      throw new ServiceUnavailableException('Could not send the email. Try again in a few minutes.');
    }
    if (!response.ok) {
      // Brevo's error body names the problem (e.g. an unverified sender or a bad key); it never contains the message itself.
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      this.logger.error(`Brevo refused the email (${response.status}): ${detail}`);
      throw new ServiceUnavailableException('Could not send the email. Try again in a few minutes.');
    }
  }
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A short, plain email carrying a one-time code. */
export function codeEmail(input: { to: string; name: string; code: string; purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD'; minutes: number }): EmailMessage {
  const reset = input.purpose === 'RESET_PASSWORD';
  const subject = reset ? `Your Invento password reset code: ${input.code}` : `Your Invento verification code: ${input.code}`;
  const action = reset ? 'reset your Invento password' : 'verify your email address in Invento';
  const ignore = reset
    ? "If you didn't ask to reset your password, ignore this email. Your password stays the same."
    : "If you didn't create an Invento account, ignore this email.";
  const greeting = input.name.trim() ? `Hello ${input.name.trim()},` : 'Hello,';
  const text = [greeting, '', `Use this code to ${action}:`, '', input.code, '', `It expires in ${input.minutes} minutes and can be used once.`, '', ignore, '', 'Invento'].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">
<p>${escapeHtml(greeting)}</p>
<p>Use this code to ${action}:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:16px 0">${input.code}</p>
<p>It expires in ${input.minutes} minutes and can be used once.</p>
<p style="color:#555">${escapeHtml(ignore)}</p>
<p>Invento</p>
</div>`;
  return { to: input.to, subject, text, html };
}
