import { describe, expect, it } from 'vitest';
import { apiDocsEnabled, corsOriginPolicy } from './http-security.js';

const check = (policy: ReturnType<typeof corsOriginPolicy>, origin?: string) => {
  let result: boolean | undefined;
  policy(origin, (_error, allow) => { result = allow; });
  return result;
};

describe('http security', () => {
  it('always allows native requests without an Origin', () => {
    expect(check(corsOriginPolicy({ NODE_ENV: 'production' }))).toBe(true);
  });
  it('allows only listed browser origins', () => {
    const policy = corsOriginPolicy({ NODE_ENV: 'production', CORS_ORIGINS: 'https://admin.example.com/, invento-admin.onrender.com' });
    expect(check(policy, 'https://admin.example.com')).toBe(true);
    expect(check(policy, 'https://invento-admin.onrender.com')).toBe(true);
    expect(check(policy, 'https://evil.example.com')).toBe(false);
    expect(check(policy, 'http://localhost:5173')).toBe(false);
  });
  it('allows localhost in development only when no list is set', () => {
    expect(check(corsOriginPolicy({ NODE_ENV: 'development' }), 'http://localhost:5173')).toBe(true);
    expect(check(corsOriginPolicy({ NODE_ENV: 'development' }), 'http://127.0.0.1:8081')).toBe(true);
    expect(check(corsOriginPolicy({ NODE_ENV: 'development' }), 'https://evil.example.com')).toBe(false);
    expect(check(corsOriginPolicy({ NODE_ENV: 'production' }), 'http://localhost:5173')).toBe(false);
  });
  it('hides API docs in production unless asked', () => {
    expect(apiDocsEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(apiDocsEnabled({ NODE_ENV: 'production', API_DOCS: 'true' })).toBe(true);
    expect(apiDocsEnabled({ NODE_ENV: 'development' })).toBe(true);
  });
});
