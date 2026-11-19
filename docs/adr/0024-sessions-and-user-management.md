# 0024 — Session management and user management

- **Status:** Accepted
- **Date:** 2026-11-19 (verified against better-auth 1.7.22)

## Context

Sessions lasted 7 days and extended themselves with every use, nobody could see or end them, and
an account could neither be disabled nor deleted: after a compromise neither the user nor the
operator could reliably throw an attacker out, and someone removed from every budget kept an
account with every capability of a logged-in user (create budgets, YNAB import, Healthchecks URLs,
…). Hard-to-reverse choices are the meaning of "disabled" versus "deleted", and what happens to
budgets when their last owner goes.

## Decision

### Sessions

- **Own endpoints, no tokens.** `GET /api/account/sessions` lists the user's live sessions (user
  agent, IP, created, last active, `current`), `DELETE /api/account/sessions/:id` ends one,
  `POST /api/account/sessions/revoke-others` ends all but the current one. The id in the URL is the
  session row's `id`, an opaque value that authenticates nothing (the cookie carries a different,
  secret `token`). There is no user id in any URL: every statement filters by `id` **and** the
  signed-in user, so another user's session answers 404 and can't be listed or ended. better-auth's
  own `/api/auth/list-sessions` returns the secret tokens; it is blocked.
- **Lifetime.** Idle timeout stays at **7 days** (sliding; `last active` is refreshed at most once
  per hour, so the list is accurate to the hour). New: an **absolute maximum of 30 days** since
  sign-in, however busy the session is. better-auth has no such limit, so it is checked in
  `requireSession` and, for better-auth's own endpoints, in its `before` hook
  (`discardIfDead`); a session past it is deleted and treated as signed out. Stale sessions of a
  user are deleted when they sign in. Shorter idle times were rejected: a household budget is
  opened weekly at best, and the actual protection comes from visibility plus revocation.

### Disabling and deleting users

- **Disabled** is a reversible state, `users.disabled_at` (our own column, not better-auth's
  `admin` plugin: that plugin brings roles, impersonation and a second permission model we don't
  want). Disabling, in one transaction, sets the flag, deletes all sessions, pending second-factor
  challenges and trusted-device records, and revokes the user's **open invitations** (they'd be a
  way in for someone else). Memberships and data stay, so enabling restores the account exactly;
  enabling again deletes sessions (a session that slipped in must not come back to life).
- **Enforcement has no cache window.** `requireSession` reads the account from the database on
  every request, so a disabled user's session is rejected on the very next request. Sign-in is
  refused for every path (password, second-factor verification, trusted device) by one hook on
  session creation (`databaseHooks.session.create.before`, `403 ACCOUNT_DISABLED`; only reached
  after the password was right, so it reveals nothing to a guesser). An `after` hook closes the
  race with a sign-in that is committing while the user is being disabled (a locking read of the
  user row). better-auth's own endpoints see the same rule through the `before` hook.
- **Deleted** is permanent: the row is removed and the database cascades to sessions, login
  methods, second factor, memberships and the user's invitations; the sign-in backoff counter for
  the email is removed. The email can only come back through a new invitation.
- **Budgets of a deleted user** (budgets are never orphaned or handed to someone else):
  - the user is an owner of a budget with **another owner** → the membership is just removed;
  - the user is the **last owner of a budget with other members** → deletion is refused
    (`409 owns_shared_budgets`, listing the budgets). Ownership has to be handed over by the user
    on the budget's members page first (a disabled account has to be re-enabled for that). The
    instance owner deliberately cannot reassign budgets, because that would let them read other
    people's finances; until then the account can be disabled;
  - the user is the **only member** of a budget → refused (`409 owns_budgets`) unless the request
    says `?deleteOwnBudgets=true`; then those budgets are deleted with the account. The UI lists
    them and asks for confirmation.
  - The user row and the budgets involved are locked in the transaction (budgets in id order, as
    the members routes lock them), so a concurrent invitation or role change can't make the counts
    stale.
- **One instance owner, always.** The instance owner can neither be disabled nor deleted, not even
  by themselves (`409 instance_owner`); the guard is part of the `UPDATE`/`DELETE` statements
  (`instance_role <> 'owner'`) on top of the check, under a row lock, so concurrent requests can't
  get around it. Nothing changes `instance_role`; a transfer is still not implemented.
- **Admin endpoints** `GET /api/admin/users`, `POST …/:id/disable`, `POST …/:id/enable`,
  `DELETE …/:id` sit behind `requireSession` + `requireInstanceOwner` like the system endpoints. The
  list shows name, email, 2FA state, creation, last activity, state and the user's budgets (name,
  role) — the instance owner thereby sees budget _names_, never their contents.

### Not part of this decision

Mandatory two-factor authentication for the instance (tracked separately); OIDC; email-based
account recovery; an audit log of admin actions; letting the instance owner end a user's sessions
without disabling them (disabling and re-enabling does that).

## Consequences

- One migration (`0019_user_disabled`), a nullable column: safe for existing data.
- Every authenticated request costs one more indexed primary-key read (the account state).
- A user who is last owner of a shared budget and unreachable can't be deleted, only disabled.
  This is on purpose; the operator with database access can still do anything.
- The built-in better-auth endpoints `revoke-session` (by token), `revoke-sessions` and
  `revoke-other-sessions` stay reachable but are scoped to the caller by better-auth.
