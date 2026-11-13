/** Session state: who is logged in, whether first-run setup is pending, and the auth calls. */
import { queryOptions } from "@tanstack/react-query";
import { api } from "./api.ts";
import { i18next } from "./i18n/index.ts";
import { queryClient } from "./query-client.ts";

export const setupQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: async () => (await api.setup.$get()).json(),
  staleTime: 60_000,
});

/** The logged-in user with their budgets, or `null` when nobody is logged in. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const res = await api.me.$get();
    if (res.status === 401) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  staleTime: 30_000,
});

export class AuthError extends Error {}

/** Posts to better-auth (`/api/auth/*`); throws an `AuthError` with a translated message. */
async function authCall(path: string, body: Record<string, string>) {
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
  if (res.ok) return;
  const payload = (await res.json().catch(() => ({}))) as { code?: string };
  throw new AuthError(authErrorMessage(payload.code, res.status));
}

export function authErrorMessage(code: string | undefined, status: number): string {
  const t = i18next.t.bind(i18next);
  switch (code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return t("auth.errors.invalidCredentials");
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return t("auth.errors.emailTaken");
    case "PASSWORD_TOO_SHORT":
      return t("auth.errors.passwordTooShort");
    case "SIGNUP_CLOSED":
      return t("auth.errors.signupClosed");
    default:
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

export async function signUp(input: { name: string; email: string; password: string }) {
  await authCall("sign-up/email", input);
  await refreshSession();
}

export async function signIn(input: { email: string; password: string }) {
  await authCall("sign-in/email", input);
  await refreshSession();
}

export async function signOut() {
  await authCall("sign-out", {});
  await refreshSession();
}

/** Only follow redirects within this app. */
export const safeRedirect = (value: unknown) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : undefined;
