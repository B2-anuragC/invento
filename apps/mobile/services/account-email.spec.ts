import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ACCOUNT_FOR_EMAIL_MESSAGE, PASSWORD_RULE_MESSAGE } from '@invento/shared';

const api = vi.hoisted(() => ({
  appSession: { current: null as unknown },
  accountEmailRequest: vi.fn(),
  persistSession: vi.fn(async () => undefined),
}));
vi.mock('./api', () => api);
vi.mock('./runtime-mode', () => ({ isDeviceOnly: (session: { mode?: string } | null) => session?.mode === 'guest' }));

import { fetchEmailVerified, requestPasswordReset, resetPasswordAndSignIn } from './account-email';

class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
const user = { id: 'u1', name: 'Owner', email: 'owner@example.com' };

describe('account email', () => {
  beforeEach(() => { api.accountEmailRequest.mockReset(); api.persistSession.mockClear(); api.appSession.current = null; });

  it('signs in after a reset the way sign-in does: saved session, no business chosen yet', async () => {
    api.accountEmailRequest.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', user });
    const session = await resetPasswordAndSignIn(' owner@example.com ', '123456', 'New password 2!');
    expect(api.accountEmailRequest).toHaveBeenCalledWith('/auth/password-reset/confirm', 'POST', { email: 'owner@example.com', code: '123456', newPassword: 'New password 2!' }, undefined);
    expect(session).toEqual({ accessToken: 'a', refreshToken: 'r', user, businessId: '' });
    expect(api.appSession.current).toBe(session);
    expect(api.persistSession).toHaveBeenCalledWith(session);
  });

  it('says a connection is needed when the server cannot be reached, and keeps server messages', async () => {
    api.accountEmailRequest.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(requestPasswordReset('a@b.c')).rejects.toThrow('needs a connection');
    api.accountEmailRequest.mockRejectedValueOnce(new ApiError('Email is not set up on this server.', 503));
    await expect(requestPasswordReset('a@b.c')).rejects.toThrow('Email is not set up on this server.');
    api.accountEmailRequest.mockRejectedValueOnce(new ApiError('newPassword is not strong enough', 422));
    await expect(resetPasswordAndSignIn('a@b.c', '123456', 'weak')).rejects.toThrow(PASSWORD_RULE_MESSAGE);
    expect(api.persistSession).not.toHaveBeenCalled();
  });

  it('passes on the server saying no account uses the email', async () => {
    api.accountEmailRequest.mockRejectedValueOnce(new ApiError(NO_ACCOUNT_FOR_EMAIL_MESSAGE, 404));
    await expect(requestPasswordReset('nobody@example.com')).rejects.toThrow(NO_ACCOUNT_FOR_EMAIL_MESSAGE);
  });

  it('asks the server whether the email is verified, never for a guest shop', async () => {
    expect(await fetchEmailVerified({ mode: 'guest' } as never)).toBeNull();
    expect(api.accountEmailRequest).not.toHaveBeenCalled();
    api.accountEmailRequest.mockResolvedValueOnce({ emailVerified: false });
    expect(await fetchEmailVerified({ user } as never)).toBe(false);
    api.accountEmailRequest.mockRejectedValueOnce(new TypeError('offline'));
    expect(await fetchEmailVerified({ user } as never)).toBeNull();
  });
});
