/** Session state: who is logged in, whether first-run setup is pending, and the auth calls. */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "./api.ts";
import { i18next } from "./i18n/index.ts";
import {
  clearUserCache,
  forgetUser,
  getLastUser,
  keepOffline,
  setCurrentUser,
} from "./offline/cache.ts";
import { clearUserQueue } from "./offline/queue.ts";
import { queryClient } from "./query-client.ts";

// `setup` and `me` are kept for offline use and answered from the saved copy when the server can't
// be reached (ADR 0030), so the app can start without a connection: `networkMode: "always"` lets
// them run instead of waiting for one.
export const setupQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: () => keepOffline("setup", async () => (await api.setup.$get()).json()),
  staleTime: 60_000,
  networkMode: "always",
});

/** The logged-in user with their budgets, or `null` when nobody is logged in. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const me = await keepOffline(
      "me",
      async () => {
        const res = await api.me.$get();
        if (res.status === 401) return null;
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        return res.json();
      },
      (data) => data.user.id,
    );
    setCurrentUser(me?.user.id ?? null);
    return me;
  },
  staleTime: 30_000,
  networkMode: "always",
});

/**
 * Single-person mode (docs/platform.md#single-person-mode): the account has exactly one
 * workspace, and nothing about choosing, creating, sharing or deleting workspaces is shown.
 */
export function useSinglePerson(): boolean {
  return useQuery(meQuery).data?.singlePerson ?? false;
}

/** A failed auth call; `code` is better-auth's error code (e.g. `INVALID_CODE`), if it sent one. */
export class AuthError extends Error {
  code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** Posts to better-auth (`/api/auth/*`); throws an `AuthError` with a translated message. */
async function authCall<T = Record<string, unknown>>(
  path: string,
  body: Record<string, string | boolean>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthError(i18next.t("auth.errors.generic"));
  }
  if (res.ok) return (await res.json().catch(() => ({}))) as T;
  const payload = (await res.json().catch(() => ({}))) as {
    code?: string;
    retryAfterSeconds?: number;
  };
  throw new AuthError(
    authErrorMessage(payload.code, res.status, payload.retryAfterSeconds),
    payload.code,
  );
}

export function authErrorMessage(
  code: string | undefined,
  status: number,
  retryAfterSeconds?: number,
): string {
  const t = i18next.t.bind(i18next);
  switch (code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return t("auth.errors.invalidCredentials");
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return t("auth.errors.emailTaken");
    case "PASSWORD_TOO_SHORT":
      return t("auth.errors.passwordTooShort");
    case "PASSWORD_COMPROMISED":
      return t("auth.errors.passwordCompromised");
    case "INVALID_NAME":
      return t("auth.errors.invalidName");
    case "INVALID_SETUP_TOKEN":
      return t("auth.errors.invalidSetupToken");
    case "SIGNUP_CLOSED":
      return t("auth.errors.signupClosed");
    case "INVALID_CODE":
      return t("auth.errors.invalidCode");
    case "INVALID_BACKUP_CODE":
      return t("auth.errors.invalidBackupCode");
    case "INVALID_TWO_FACTOR_COOKIE":
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return t("auth.errors.challengeExpired");
    case "SIGN_IN_LOCKED":
      return t("auth.errors.signInLocked", { minutes: Math.ceil((retryAfterSeconds ?? 60) / 60) });
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return t("auth.errors.locked");
    case "ACCOUNT_DISABLED":
      return t("auth.errors.accountDisabled");
    case "INVALID_PASSWORD":
      return t("auth.errors.invalidPassword");
    default:
      if (status === 429) return t("auth.errors.rateLimited");
      return status === 401 ? t("auth.errors.invalidCredentials") : t("auth.errors.generic");
  }
}

/** After login/logout/sign-up: drop data of the previous session and reload who is who. */
export async function refreshSession() {
  queryClient.removeQueries({
    predicate: (q) => q.queryKey[0] !== "me" && q.queryKey[0] !== "setup",
  });
  await Promise.all([
    queryClient.fetchQuery({ ...meQuery, staleTime: 0 }),
    queryClient.fetchQuery({ ...setupQuery, staleTime: 0 }),
  ]);
}

export async function signUp(input: {
  setupToken: string;
  name: string;
  email: string;
  password: string;
}) {
  await authCall("sign-up/email", input);
  await refreshSession();
}

/**
 * Signs in with email and password. For a user with two-factor authentication this does **not**
 * create a session: it returns `{ twoFactorRequired: true }` and the caller continues with
 * {@link verifyTwoFactor}.
 */
export async function signIn(input: { email: string; password: string }) {
  const res = await authCall<{ twoFactorRedirect?: boolean }>("sign-in/email", input);
  if (res.twoFactorRedirect) return { twoFactorRequired: true };
  await refreshSession();
  return { twoFactorRequired: false };
}

/** Second step of the login: a TOTP code or a backup code. Creates the session. */
export async function verifyTwoFactor(input: {
  kind: "totp" | "backup";
  code: string;
  trustDevice: boolean;
}) {
  const body = { code: input.code.trim(), trustDevice: input.trustDevice };
  await authCall(
    input.kind === "totp" ? "two-factor/verify-totp" : "two-factor/verify-backup-code",
    body,
  );
  await refreshSession();
}

export async function signOut() {
  const userId = queryClient.getQueryData(meQuery.queryKey)?.user.id ?? getLastUser();
  await authCall("sign-out", {});
  // Nothing of this user stays on the device: neither the saved copy of their data nor entries
  // that were never sent (the caller has warned about those, ADR 0030).
  if (userId) await Promise.all([clearUserCache(userId), clearUserQueue(userId)]);
  forgetUser();
  await refreshSession();
}

// --- Account security (ADR 0021) ------------------------------------------------------

/** Starts the setup; the second factor only counts after {@link confirmTwoFactor}. */
export const enableTwoFactor = (password: string) =>
  authCall<{ totpURI: string; backupCodes: string[] }>("two-factor/enable", { password });

export async function confirmTwoFactor(code: string) {
  await authCall("two-factor/verify-totp", { code: code.trim() });
  await refreshSession();
}

export async function disableTwoFactor(password: string) {
  await authCall("two-factor/disable", { password });
  await refreshSession();
}

export async function regenerateBackupCodes(password: string) {
  const res = await authCall<{ backupCodes: string[] }>("two-factor/generate-backup-codes", {
    password,
  });
  return res.backupCodes;
}

/** Changes the password; every other device is signed out (`revokeOtherSessions`). */
export const changePassword = (currentPassword: string, newPassword: string) =>
  authCall("change-password", { currentPassword, newPassword, revokeOtherSessions: true });

/** Changes the display name; the server answers with the trimmed name. */
export async function changeDisplayName(name: string) {
  const res = await api.account.profile.$patch({ json: { name } });
  if (!res.ok) throw new Error(i18next.t("auth.errors.generic"));
  await queryClient.invalidateQueries();
}

/** Only follow redirects within this app. */
export const safeRedirect = (value: unknown) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : undefined;
