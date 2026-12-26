/**
 * Session-hint cookie + boot-refresh rule.
 *
 * The SPA keeps the access token in memory only, so a page reload has to ask
 * the server for a new one through the HttpOnly refresh cookie. To avoid firing
 * that request (and getting a noisy 401, or a 429 once throttled) from a
 * browser that has never signed in, the client keeps a non-sensitive hint
 * cookie plus a sessionStorage profile marker.
 *
 * Neither marker is a credential: they are never accepted by the API as
 * authentication, and the hint cookie holds no token material. They only decide
 * whether a boot refresh is worth attempting; the server still decides whether
 * the refresh cookie is valid.
 */
export const SESSION_HINT_COOKIE_NAME = 'vault.session.hint';
export const SESSION_HINT_VALUE = '1';
export const SESSION_HINT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export interface BootRefreshSignals {
  /** True when the browser still carries `vault.session.hint=1`. */
  readonly hasHintCookie: boolean;
  /** True when sessionStorage still holds the non-sensitive profile marker. */
  readonly hasStoredProfile: boolean;
}

/**
 * True when the browser shows at least one sign that a session may exist.
 * `false` means skip the refresh exchange entirely; `true` means "try" — the
 * API answers 401 when the refresh cookie is missing or no longer valid.
 */
export function shouldAttemptBootRefresh(signals: BootRefreshSignals): boolean {
  return signals.hasHintCookie || signals.hasStoredProfile;
}

/**
 * Serialises the hint cookie. Not HttpOnly and not Secure by design: the script
 * must be able to read and clear it, and it carries nothing secret. `SameSite=Lax`
 * keeps it on same-origin navigation only.
 */
export function serializeSessionHintCookie(
  active: boolean,
  maxAgeSeconds: number = SESSION_HINT_MAX_AGE_SECONDS
): string {
  return active
    ? `${SESSION_HINT_COOKIE_NAME}=${SESSION_HINT_VALUE}; path=/; max-age=${maxAgeSeconds}; SameSite=Lax`
    : `${SESSION_HINT_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
}

/** Reads a `document.cookie`-style header; exact `vault.session.hint=1` only. */
export function parseSessionHintCookie(cookieHeader: string): boolean {
  return cookieHeader
    .split(';')
    .map((entry) => entry.trim())
    .some((entry) => entry === `${SESSION_HINT_COOKIE_NAME}=${SESSION_HINT_VALUE}`);
}
