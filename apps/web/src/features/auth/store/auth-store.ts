import { create } from 'zustand';
import {
  hasPermission,
  parseSessionHintCookie,
  serializeSessionHintCookie,
  type MeResponseDto,
  type Permission,
} from '@rbac/shared';

/**
 * Client session state.
 *
 * Security posture:
 *  - the **access token is never persisted**. It stays in this in-memory store
 *    and is dropped on reload, which forces a cookie-backed refresh — the token
 *    is only useful to an attacker who can also read the HttpOnly cookie;
 *  - the profile persisted to `sessionStorage` contains no credential material,
 *    only display metadata and the permission list used for UI gating;
 *  - `localStorage` is never used: anything there survives the tab and is
 *    readable by any script running on the origin.
 */

const STORAGE_KEY = 'vault.session.profile';

/**
 * Non-sensitive hint cookie (1 = a refresh cookie was issued to this browser).
 * It carries no credential: it only tells the boot code whether a silent
 * `POST /auth/refresh` can possibly succeed, so a first-time visitor does not
 * trigger a 401 (and, after repeated visits, a 429) for a session that does not
 * exist. The actual refresh credential stays HttpOnly.
 */
function setSessionHint(active: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = serializeSessionHintCookie(active);
  } catch {
    // Cookie access blocked: the refresh exchange simply runs on boot.
  }
}

export function hasSessionHint(): boolean {
  if (typeof document === 'undefined') return false;
  return parseSessionHintCookie(document.cookie);
}

export function hasStoredProfile(): boolean {
  return readPersistedProfile() !== null;
}

interface PersistedProfile {
  user: MeResponseDto;
}

export interface AuthState {
  user: MeResponseDto | null;
  accessToken: string | null;
  /** True while the post-reload refresh exchange has not resolved yet. */
  isRestoring: boolean;
  /** Human-readable reason the last session ended, if any. */
  terminatedReason: string | null;

  setSession: (user: MeResponseDto, accessToken: string) => void;
  setAccessToken: (accessToken: string) => void;
  setUser: (user: MeResponseDto) => void;
  setRestoring: (isRestoring: boolean) => void;
  clearSession: (reason?: string) => void;
}

function readPersistedProfile(): MeResponseDto | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedProfile;
    return parsed.user ?? null;
  } catch {
    return null;
  }
}

function writePersistedProfile(user: MeResponseDto | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (user === null) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ user }));
  } catch {
    // Storage can be unavailable (private mode, quota). The in-memory session
    // still works, so failing to persist is not fatal.
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  user: readPersistedProfile(),
  accessToken: null,
  isRestoring: true,
  terminatedReason: null,

  setSession: (user, accessToken) => {
    writePersistedProfile(user);
    setSessionHint(true);
    set({ user, accessToken, isRestoring: false, terminatedReason: null });
  },

  setAccessToken: (accessToken) => set({ accessToken }),

  setUser: (user) => {
    writePersistedProfile(user);
    set({ user });
  },

  setRestoring: (isRestoring) => set({ isRestoring }),

  clearSession: (reason) => {
    setSessionHint(false);
    writePersistedProfile(null);
    set({ user: null, accessToken: null, isRestoring: false, terminatedReason: reason ?? null });
  },
}));

/** Non-reactive read used by the HTTP client, which lives outside React. */
export function getAccessToken(): string | null {
  return useAuthStore.getState().accessToken;
}

/** Permission gate shared by routes and navigation items. */
export function useHasPermission(permission: Permission): boolean {
  const user = useAuthStore((state) => state.user);
  if (!user) return false;
  return hasPermission({ role: user.role, permissions: user.permissions }, permission);
}

export function useHasAnyPermission(permissions: readonly Permission[]): boolean {
  const user = useAuthStore((state) => state.user);
  if (!user) return false;
  if (permissions.length === 0) return false;
  return permissions.some((permission) =>
    hasPermission({ role: user.role, permissions: user.permissions }, permission)
  );
}