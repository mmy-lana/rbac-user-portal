import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// Compiled package (dist/), same artifact the API and the web app consume.
import {
  SESSION_HINT_COOKIE_NAME,
  SESSION_HINT_MAX_AGE_SECONDS,
  parseSessionHintCookie,
  serializeSessionHintCookie,
  shouldAttemptBootRefresh,
} from '../dist/utils/session-hint.util.js';

/**
 * Boot-refresh decision: the client-side rule that decides whether a page load
 * is worth asking `/auth/refresh` for a session. These tests pin the four inputs
 * that matter — first visit, existing session, stale/missing hint, post-logout
 * state — and the cookie format that carries the hint.
 */
describe('shouldAttemptBootRefresh — when to try restoring a session', () => {
  test('first visit (no hint, no stored profile) skips the refresh exchange', () => {
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: false, hasStoredProfile: false }),
      false
    );
  });

  test('existing session (hint cookie present) attempts the refresh', () => {
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: true, hasStoredProfile: false }),
      true
    );
  });

  test('existing session (stored profile only, e.g. hint expired) still attempts the refresh', () => {
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: false, hasStoredProfile: true }),
      true
    );
  });

  test('both signals present still just attempts the refresh once per load', () => {
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: true, hasStoredProfile: true }),
      true
    );
  });
});

describe('session hint cookie format', () => {
  test('active hint is a readable, same-site, non-credential marker', () => {
    const cookie = serializeSessionHintCookie(true);
    assert.equal(
      cookie,
      `${SESSION_HINT_COOKIE_NAME}=1; path=/; max-age=${SESSION_HINT_MAX_AGE_SECONDS}; SameSite=Lax`
    );
    assert.equal(SESSION_HINT_MAX_AGE_SECONDS, 7 * 24 * 60 * 60);
    assert.doesNotMatch(cookie, /HttpOnly/i);
    assert.doesNotMatch(cookie, /Secure/i);
    assert.equal(cookie.includes('token'), false);
  });

  test('clearing the hint expires it immediately', () => {
    const cleared = serializeSessionHintCookie(false);
    assert.equal(cleared, `${SESSION_HINT_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`);
    assert.equal(parseSessionHintCookie(cleared), false);
  });

  test('parser matches only the exact active entry', () => {
    const active = serializeSessionHintCookie(true);
    assert.equal(parseSessionHintCookie(active), true);
    assert.equal(parseSessionHintCookie(''), false);
    assert.equal(parseSessionHintCookie('other=1'), false);
    assert.equal(parseSessionHintCookie(`${SESSION_HINT_COOKIE_NAME}=0`), false);
    assert.equal(parseSessionHintCookie(`${SESSION_HINT_COOKIE_NAME}=1x`), false);
    assert.equal(parseSessionHintCookie(`${SESSION_HINT_COOKIE_NAME}extra=1`), false);
    assert.equal(
      parseSessionHintCookie(`theme=dark; ${SESSION_HINT_COOKIE_NAME}=1; locale=en`),
      true
    );
  });
});

describe('boot state transitions (stale hint / failed refresh / logout)', () => {
  test('stale hint: cookie present -> attempt refresh -> failed refresh clears the hint', () => {
    // Boot with only the hint cookie (stale: the refresh cookie is gone).
    assert.equal(
      shouldAttemptBootRefresh({
        hasHintCookie: parseSessionHintCookie(serializeSessionHintCookie(true)),
        hasStoredProfile: false,
      }),
      true
    );
    // A failed refresh runs clearSession(), which expires the hint cookie.
    const cookieAfterFailure = serializeSessionHintCookie(false);
    assert.equal(parseSessionHintCookie(cookieAfterFailure), false);
    // The next boot sees nothing and skips the exchange.
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: parseSessionHintCookie(cookieAfterFailure), hasStoredProfile: false }),
      false
    );
  });

  test('logout: hint cleared -> subsequent visits do not attempt a refresh', () => {
    const afterLogout = parseSessionHintCookie(serializeSessionHintCookie(false));
    assert.equal(afterLogout, false);
    assert.equal(
      shouldAttemptBootRefresh({ hasHintCookie: afterLogout, hasStoredProfile: false }),
      false
    );
  });
});
