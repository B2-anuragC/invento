// Email verification and forgotten-password reset: the server emails a 6-digit
// code. Both need a connection (the account lives on the server).
import { PASSWORD_RULE_MESSAGE } from '@invento/shared';

import { accountEmailRequest, appSession, persistSession, type AppSession, type LoginResponse } from './api';
import { isDeviceOnly } from './runtime-mode';

const OFFLINE_MESSAGE = 'This needs a connection. Try again when you are online.';

/** Turns a failed request into words for the person: no connection, or the server's own message. */
function plain(error: unknown): Error {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return new Error(OFFLINE_MESSAGE);
  // The server's check of the new password names the field; say what it needs instead.
  if (error instanceof Error && /newPassword/.test(error.message)) return new Error(PASSWORD_RULE_MESSAGE);
  return error instanceof Error ? error : new Error('Something went wrong. Try again.');
}

async function call<T>(path: string, method: 'GET' | 'POST', body?: unknown, session?: AppSession | null): Promise<T> {
  try {
    return await accountEmailRequest<T>(path, method, body, session);
  } catch (error) {
    throw plain(error);
  }
}

/** Whether the signed-in account has verified its email; null for a guest shop or when the server cannot be asked. */
export async function fetchEmailVerified(session: AppSession | null): Promise<boolean | null> {
  if (!session || isDeviceOnly(session)) return null;
  try {
    const me = await accountEmailRequest<{ emailVerified?: boolean }>('/auth/me', 'GET', undefined, session);
    return typeof me.emailVerified === 'boolean' ? me.emailVerified : null;
  } catch {
    return null;
  }
}

/** Emails a verification code to the signed-in account. */
export function sendVerificationCode(session: AppSession) {
  return call<{ sent: boolean; emailVerified: boolean }>('/auth/verify-email/send', 'POST', {}, session);
}

export function confirmVerificationCode(session: AppSession, code: string) {
  return call<{ emailVerified: boolean }>('/auth/verify-email/confirm', 'POST', { code }, session);
}

/** Emails a reset code; fails with the server's plain message when no account uses the email. */
export async function requestPasswordReset(email: string): Promise<void> {
  await call<{ sent: true }>('/auth/password-reset/send', 'POST', { email: email.trim() });
}

/**
 * Sets a new password with the emailed code and signs in on this phone, the
 * same way signing in does (a business is chosen next). Other devices are
 * signed out.
 */
export async function resetPasswordAndSignIn(email: string, code: string, newPassword: string): Promise<AppSession> {
  const response = await call<LoginResponse>('/auth/password-reset/confirm', 'POST', { email: email.trim(), code: code.trim(), newPassword });
  const session: AppSession = { ...response, businessId: '' };
  appSession.current = session;
  await persistSession(session);
  return session;
}
