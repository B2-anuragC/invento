import { SHOP_ID_TAKEN_MESSAGE, shopIdFrom } from "@invento/shared";
import { apiErrorMessage } from "./errors.ts";
import { networkErrorMessage } from "./registration.ts";
// import.meta.env is undefined when the unit tests load this file in node.
const base = import.meta.env?.VITE_API_URL || "/api";
// The access token stays in memory. The refresh token is also kept in this
// tab's sessionStorage, so a reload (or a code change in development) signs
// back in; closing the tab forgets it.
const SESSION_KEY = "invento.refresh";
const storage = (): Storage | undefined => {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
};
let accessToken = "";
let refreshToken = storage()?.getItem(SESSION_KEY) ?? "";
function keepRefreshToken(token: string) {
  refreshToken = token;
  try {
    if (token) storage()?.setItem(SESSION_KEY, token);
    else storage()?.removeItem(SESSION_KEY);
  } catch {
    // Storage full or blocked: the session still works until a reload.
  }
}
/** True when this tab holds a session from before a reload. */
export function hasStoredSession(): boolean {
  return Boolean(refreshToken);
}
let refreshing: Promise<void> | undefined;
let onSessionExpired = () => {};
export function setSessionExpired(handler: () => void) {
  onSessionExpired = handler;
}
export function clearSession() {
  platformSession = false;
  accessToken = "";
  keepRefreshToken("");
}
let platformSession = false;
async function send(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  const business = path.startsWith("/businesses/")
    ? decodeURIComponent(path.split("/")[2])
    : headers.get("X-Business-Id");
  // A FormData body sets its own multipart type (with the boundary).
  if (!(typeof FormData !== "undefined" && init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  if (platformSession && business)
    headers.set("X-Platform-Access", "business-management");
  return fetch(`${base}${path}`, { ...init, headers }).catch((error) => {
    throw new Error(networkErrorMessage(error));
  });
}
// A second call while the first is still running shares its result, so a
// double click or a double submit sends one request.
function singleFlight<A extends unknown[], T>(run: (...args: A) => Promise<T>) {
  let pending: Promise<T> | undefined;
  return (...args: A) =>
    (pending ??= run(...args).finally(() => {
      pending = undefined;
    }));
}
async function parse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(apiErrorMessage(body, response.status)), {
      status: response.status,
    });
  return body.data;
}
export type PanelAccess = {
  isPlatformAdmin: boolean;
  shops: { id: string; name: string; slug: string }[];
};
export async function login(
  email: string,
  password: string,
): Promise<PanelAccess> {
  const session = await parse<{ accessToken: string; refreshToken: string }>(
    await send("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  );
  return startSession(session);
}
/**
 * Deletes an account from the web (the link Play asks for): signs in with the
 * email and password, then asks the server to delete it. The panel session is
 * not started, and nothing is kept afterwards.
 */
export async function deleteAccountWithPassword(email: string, password: string): Promise<{ shops: { name: string; outcome: "deleted" | "left" }[] }> {
  const session = await parse<{ accessToken: string; refreshToken: string }>(
    await send("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  );
  const response = await fetch(`${base}/auth/delete-account`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
    body: JSON.stringify({ password }),
  }).catch((error) => { throw new Error(networkErrorMessage(error)); });
  return parse(response);
}
/** Emails a password reset code; fails with a plain message when no account uses the email. */
export async function requestPasswordReset(email: string): Promise<void> {
  await parse<{ sent: true }>(
    await send("/auth/password-reset/send", { method: "POST", body: JSON.stringify({ email: email.trim() }) }),
  );
}
/** Sets a new password with the emailed code and signs in (every other session ends). */
export const resetPassword = singleFlight(
  async (email: string, code: string, newPassword: string): Promise<PanelAccess> =>
    startSession(
      await parse<{ accessToken: string; refreshToken: string }>(
        await send("/auth/password-reset/confirm", {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), code: code.trim(), newPassword }),
        }),
      ),
    ),
);
// An account without a shop is let in too: it can only open shop setup.
async function startSession(session: {
  accessToken: string;
  refreshToken: string;
}): Promise<PanelAccess> {
  accessToken = session.accessToken;
  keepRefreshToken(session.refreshToken);
  try {
    const access = await api<PanelAccess>("/auth/panel-access");
    platformSession = access.isPlatformAdmin;
    return access;
  } catch (error) {
    await logout();
    throw error;
  }
}
export const register = singleFlight(
  async (input: {
    name: string;
    email: string;
    password: string;
  }): Promise<PanelAccess> =>
    startSession(
      await parse<{ accessToken: string; refreshToken: string }>(
        await send("/auth/register", {
          method: "POST",
          body: JSON.stringify(input),
        }),
      ),
    ),
);
/** The signed-in person's own account, including whether their email is verified. */
export type AccountProfile = { id: string; name: string; email: string; emailVerified: boolean };
export function loadAccount(): Promise<AccountProfile> {
  return api<AccountProfile>("/auth/me");
}
/** Emails a 6-digit code to the signed-in person; `emailVerified` is true when nothing needed sending. */
export function sendEmailVerification(): Promise<{ sent: boolean; emailVerified: boolean }> {
  return api("/auth/verify-email/send", { method: "POST" });
}
/** Confirms the emailed code; a shop owner can add the account to their team after this. */
export const confirmEmailVerification = singleFlight(
  (code: string): Promise<{ emailVerified: boolean }> =>
    api("/auth/verify-email/confirm", { method: "POST", body: JSON.stringify({ code: code.trim() }) }),
);
/** Creates a shop owned by the signed-in user and returns the updated access. */
export const createShop = singleFlight(
  async (input: { name: string; slug: string }) => {
    const slug = shopIdFrom(input.slug);
    try {
      const shop = await api<PanelAccess["shops"][number]>("/businesses", {
        method: "POST",
        body: JSON.stringify({ name: input.name.trim(), slug }),
      });
      return { shop, access: await api<PanelAccess>("/auth/panel-access") };
    } catch (error) {
      return ownShopFor(slug, error);
    }
  },
);
/**
 * Shop IDs are made by the app, so "already taken" by one of this account's own
 * shops means an earlier try went through and only its answer was lost. Any
 * other failure is thrown again.
 */
export async function ownShopFor(slug: string, error: unknown): Promise<{ shop: PanelAccess["shops"][number]; access: PanelAccess }> {
  if (!(error instanceof Error) || error.message !== SHOP_ID_TAKEN_MESSAGE) throw error;
  const access = await api<PanelAccess>("/auth/panel-access");
  const shop = access.shops.find((entry) => entry.slug === slug);
  if (!shop) throw error;
  return { shop, access };
}
/**
 * Signs back in after a reload from the stored refresh token. Returns null
 * when the token is missing, expired or refused, after forgetting it.
 */
// Shared: React runs start-up effects twice in development, and a refresh token is single-use.
export const resumeSession = singleFlight(async (): Promise<PanelAccess | null> => {
  if (!refreshToken) return null;
  try {
    const session = await parse<{ accessToken: string; refreshToken: string }>(
      await send("/auth/refresh", { method: "POST", body: JSON.stringify({ refreshToken }) }),
    );
    return await startSession(session);
  } catch (error) {
    // Refused or expired: forget it. Offline: keep it, so the next reload can try again.
    if ((error as { status?: number }).status) clearSession();
    else accessToken = "";
    return null;
  }
});
export async function logout() {
  const token = refreshToken;
  clearSession();
  if (token)
    await send("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refreshToken: token }),
    }).catch(() => {});
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return parse<T>(await authorized(path, init));
}
/** Sends a signed-in request, renewing the session once on a 401; the response is not read. */
async function authorized(path: string, init: RequestInit): Promise<Response> {
  let response = await send(path, init);
  if (response.status === 401 && refreshToken) {
    refreshing ??= (async () => {
      const session = await parse<{
        accessToken: string;
        refreshToken: string;
      }>(
        await send("/auth/refresh", {
          method: "POST",
          body: JSON.stringify({ refreshToken }),
        }),
      );
      accessToken = session.accessToken;
      keepRefreshToken(session.refreshToken);
    })().finally(() => {
      refreshing = undefined;
    });
    try {
      await refreshing;
      response = await send(path, init);
    } catch {
      clearSession();
      onSessionExpired();
      throw new Error("Session expired. Please sign in again.");
    }
  }
  if (response.status === 401) {
    clearSession();
    onSessionExpired();
  }
  return response;
}
/** The file name a download response suggests (Content-Disposition), or the fallback. */
export function downloadName(response: Response, fallback: string): string {
  const header = response.headers.get("Content-Disposition") ?? "";
  return /filename="?([^";]+)"?/i.exec(header)?.[1] ?? fallback;
}
/** Downloads a file (not JSON) from a signed-in route; errors are read like any other call. */
export async function apiDownload(path: string, init: RequestInit = {}, fallbackName = "download"): Promise<{ blob: Blob; name: string }> {
  const response = await authorized(path, init);
  if (!response.ok) await parse(response);
  return { blob: await response.blob(), name: downloadName(response, fallbackName) };
}
/** Uploads a form (a file) to a signed-in route and returns its data. */
export function apiUpload<T>(path: string, form: FormData, init: RequestInit = {}): Promise<T> {
  return api<T>(path, { ...init, method: "POST", body: form });
}
