// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../query-client.ts";
import { providerProps } from "../theme.ts";
import { ChangePassword, ScanStep } from "./account.tsx";
import { SignInForm } from "./auth.tsx";

// The first render of Mantine components is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const calls: { path: string; body: unknown }[] = [];
let twoFactorUser = true;
let verifyFails = false;
let changeFails: string | undefined;

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A tiny stand-in for the server: the auth endpoints plus what `refreshSession` reads. */
const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname;
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (path.startsWith("/api/auth/")) calls.push({ path: path.slice("/api/auth/".length), body });
  switch (path) {
    case "/api/auth/sign-in/email":
      return respond(200, twoFactorUser ? { twoFactorRedirect: true } : { token: "t" });
    case "/api/auth/two-factor/verify-totp":
    case "/api/auth/two-factor/verify-backup-code":
      return verifyFails
        ? respond(401, { code: "INVALID_CODE", message: "Invalid code" })
        : respond(200, { token: "t" });
    case "/api/auth/change-password":
      return changeFails
        ? respond(400, { code: changeFails, message: "no" })
        : respond(200, { status: true });
    case "/api/me":
      return respond(200, {
        user: { id: "u", name: "U", email: "u@example.com", instanceRole: "owner" },
        workspaces: [],
      });
    case "/api/setup":
      return respond(200, { needed: false });
    default:
      return respond(404, {});
  }
});

beforeEach(() => {
  calls.length = 0;
  twoFactorUser = true;
  verifyFails = false;
  changeFails = undefined;
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

function renderSignIn(onSignedIn = vi.fn(async () => {})) {
  render(
    <MantineProvider {...providerProps} env="test">
      <QueryClientProvider client={queryClient}>
        <SignInForm submitLabel="Anmelden" onSignedIn={onSignedIn} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return onSignedIn;
}

async function enterPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^E-Mail/), "u@example.com");
  await user.type(screen.getByLabelText(/^Passwort/), "correct horse battery");
  await user.click(screen.getByRole("button", { name: "Anmelden" }));
}

describe("login with two-factor authentication", () => {
  it("asks for the code after the password and signs in with it", async () => {
    const user = userEvent.setup();
    const onSignedIn = renderSignIn();
    await enterPassword(user);

    expect(await screen.findByText("Zwei-Faktor-Code")).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
    // Not logged in yet: nothing asked who the user is.
    expect(fakeFetch).not.toHaveBeenCalledWith("/api/me", expect.anything());

    await user.keyboard("123456");

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(calls.map((c) => c.path)).toEqual(["sign-in/email", "two-factor/verify-totp"]);
    expect(calls[1]?.body).toEqual({ code: "123456", trustDevice: false });
  });

  it("can use a backup code and trust the device", async () => {
    const user = userEvent.setup();
    const onSignedIn = renderSignIn();
    await enterPassword(user);
    await screen.findByText("Zwei-Faktor-Code");

    await user.click(screen.getByRole("button", { name: "Backup-Code verwenden" }));
    await user.click(screen.getByLabelText("Diesem Gerät 30 Tage vertrauen"));
    await user.type(screen.getByLabelText("Backup-Code"), "abcde-12345");
    await user.click(screen.getByRole("button", { name: "Bestätigen" }));

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(calls[1]).toEqual({
      path: "two-factor/verify-backup-code",
      body: { code: "abcde-12345", trustDevice: true },
    });
  });

  it("shows a wrong code and stays on the second step", async () => {
    verifyFails = true;
    const user = userEvent.setup();
    const onSignedIn = renderSignIn();
    await enterPassword(user);
    await screen.findByText("Zwei-Faktor-Code");

    await user.keyboard("000000");

    expect(await screen.findByText("Der Code stimmt nicht.")).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.getByText("Zwei-Faktor-Code")).toBeTruthy();
  });

  it("goes back to the password form", async () => {
    const user = userEvent.setup();
    renderSignIn();
    await enterPassword(user);
    await screen.findByText("Zwei-Faktor-Code");

    await user.click(screen.getByRole("button", { name: "Zurück zur Anmeldung" }));

    expect((screen.getByLabelText(/^E-Mail/) as HTMLInputElement).value).toBe("u@example.com");
  });

  it("skips the second step for users without it", async () => {
    twoFactorUser = false;
    const user = userEvent.setup();
    const onSignedIn = renderSignIn();
    await enterPassword(user);

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(screen.queryByText("Zwei-Faktor-Code")).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["sign-in/email"]);
  });
});

describe("two-factor setup", () => {
  const uri =
    "otpauth://totp/Workspace%20Workspace:u%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Workspace%20Workspace";

  it("shows the key for manual entry and activates with a code", async () => {
    const user = userEvent.setup();
    const onConfirmed = vi.fn();
    render(
      <MantineProvider {...providerProps} env="test">
        <QueryClientProvider client={queryClient}>
          <ScanStep uri={uri} onConfirmed={onConfirmed} onCancel={() => {}} />
        </QueryClientProvider>
      </MantineProvider>,
    );

    expect(screen.getByText("JBSW Y3DP EHPK 3PXP")).toBeTruthy();
    expect(screen.getByTitle("QR-Code für die Authenticator-App")).toBeTruthy();

    await user.click(screen.getAllByRole("textbox")[0] as HTMLElement);
    await user.keyboard("654321");

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledOnce());
    expect(calls).toEqual([{ path: "two-factor/verify-totp", body: { code: "654321" } }]);
  });
});

describe("ChangePassword", () => {
  const renderForm = () =>
    render(
      <MantineProvider {...providerProps} env="test">
        <QueryClientProvider client={queryClient}>
          <ChangePassword />
        </QueryClientProvider>
      </MantineProvider>,
    );

  const fill = async (
    user: ReturnType<typeof userEvent.setup>,
    repeat = "neues langes passwort",
  ) => {
    await user.type(screen.getByLabelText(/^Aktuelles Passwort/), "altes passwort 123");
    await user.type(
      screen.getByLabelText(/^Neues Passwort(?! wiederholen)/),
      "neues langes passwort",
    );
    await user.type(screen.getByLabelText(/^Neues Passwort wiederholen/), repeat);
  };

  it("sends both passwords and signs out the other devices", async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Passwort ändern" }));

    await waitFor(() => expect(screen.getByText(/Das Passwort wurde geändert/)).toBeTruthy());
    expect(calls).toEqual([
      {
        path: "change-password",
        body: {
          currentPassword: "altes passwort 123",
          newPassword: "neues langes passwort",
          revokeOtherSessions: true,
        },
      },
    ]);
  });

  it("does not send when the repetition differs", async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user, "etwas anderes");

    const submit = screen.getByRole("button", { name: "Passwort ändern" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    expect(screen.getByText("Die beiden neuen Passwörter stimmen nicht überein.")).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it("shows the server's reason for a rejected password", async () => {
    changeFails = "PASSWORD_COMPROMISED";
    const user = userEvent.setup();
    renderForm();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Passwort ändern" }));

    await waitFor(() => expect(screen.getByText(/bekannten Datenlecks auf/)).toBeTruthy());
  });
});
