import helmet from 'helmet';

const localOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const normalize = (origin: string) => {
  const value = origin.trim().replace(/\/+$/, '');
  return !value || /^https?:\/\//.test(value) ? value : `https://${value}`;
};

/**
 * Browsers that may call the API. Native apps send no Origin header and are always allowed.
 * CORS_ORIGINS is a comma-separated list; without it, development allows localhost and production allows no browser origin.
 */
export function corsOriginPolicy(env: NodeJS.ProcessEnv = process.env) {
  const allowed = new Set((env.CORS_ORIGINS ?? '').split(',').map(normalize).filter(Boolean));
  const allowLocal = !allowed.size && env.NODE_ENV !== 'production';
  return (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
    if (!origin) return callback(null, true);
    const value = origin.replace(/\/+$/, '');
    callback(null, allowed.has('*') || allowed.has(value) || (allowLocal && localOrigin.test(value)));
  };
}

/** Swagger UI is for development; production shows it only when API_DOCS=true. */
export function apiDocsEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.API_DOCS === 'true' || (env.NODE_ENV !== 'production' && env.API_DOCS !== 'false');
}

export function securityHeaders(docsEnabled: boolean) {
  return helmet({
    // Swagger UI needs inline styles and scripts; the JSON API and file downloads keep the strict default policy.
    contentSecurityPolicy: docsEnabled ? false : undefined,
    // Photos are shown by the admin site and the Expo web app, which run on other origins.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
}
