import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/**
 * Limits on sign-in, sign-up and password checks, so a password cannot be
 * guessed by trying many and an email list cannot be built by signing up.
 *
 * Kept in memory: the API runs as one instance (render.yaml, a persistent disk),
 * so the counts are shared by every request. A restart clears them, which only
 * gives an attacker a fresh window; move this to Redis before running several
 * instances.
 */
export const AUTH_LIMITS = {
  /** Wrong passwords for one account before it waits. */
  passwordFailures: { attempts: 5, windowMs: 15 * 60_000 },
  /** Sign-in attempts from one address, whatever the account. */
  loginPerAddress: { attempts: 30, windowMs: 15 * 60_000 },
  registerPerAddress: { attempts: 10, windowMs: 60 * 60_000 },
  refreshPerAddress: { attempts: 120, windowMs: 60_000 },
  /** Emails with a code (verification or reset) for one account or email address. */
  codeEmailsPerAccount: { attempts: 3, windowMs: 15 * 60_000 },
  /** Emails with a code asked from one address, whatever the account. */
  codeEmailsPerAddress: { attempts: 10, windowMs: 15 * 60_000 },
  /** Codes typed from one address or for one account (each code also dies after 5 wrong tries). */
  codeChecksPerAddress: { attempts: 30, windowMs: 15 * 60_000 },
  codeChecksPerAccount: { attempts: 10, windowMs: 15 * 60_000 },
} as const;
type Limit = { attempts: number; windowMs: number };
const MAX_KEYS = 50_000;

@Injectable()
export class AuthRateLimiter {
  private readonly hits = new Map<string, number[]>();
  /** The clock; tests replace it. */
  now: () => number = () => Date.now();

  /** Counts an attempt and refuses it once the limit for the window is reached. */
  consume(key: string, limit: Limit, message = 'Too many attempts. Wait a few minutes and try again.') {
    this.check(key, limit, message);
    this.record(key, limit);
  }

  /** Off only for the database test suite, which signs up a new account for every test (vitest.config.e2e.ts). */
  enabled = process.env.AUTH_RATE_LIMIT !== 'off';

  /** Refuses while the limit is reached, without counting this attempt. */
  check(key: string, limit: Limit, message = 'Too many attempts. Wait a few minutes and try again.') {
    if (!this.enabled) return;
    const recent = this.recent(key, limit);
    if (recent.length >= limit.attempts) {
      const waitMinutes = Math.max(1, Math.ceil((recent[0] + limit.windowMs - this.now()) / 60_000));
      throw new HttpException(`${message} (about ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'})`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Counts a failed attempt (a wrong password). */
  record(key: string, limit: Limit) {
    const recent = this.recent(key, limit);
    recent.push(this.now());
    this.hits.set(key, recent);
    if (this.hits.size > MAX_KEYS) this.prune();
  }

  /** Forgets the failures of a key (after the right password). */
  clear(key: string) {
    this.hits.delete(key);
  }

  private recent(key: string, limit: Limit) {
    const since = this.now() - limit.windowMs;
    return (this.hits.get(key) ?? []).filter((time) => time > since);
  }

  /** Drops keys with nothing in the longest window, then the oldest, so memory stays bounded. */
  private prune() {
    const longest = Math.max(...Object.values(AUTH_LIMITS).map((limit) => limit.windowMs));
    const since = this.now() - longest;
    for (const [key, times] of this.hits) if (!times.some((time) => time > since)) this.hits.delete(key);
    for (const key of this.hits.keys()) { if (this.hits.size <= MAX_KEYS) break; this.hits.delete(key); }
  }
}
