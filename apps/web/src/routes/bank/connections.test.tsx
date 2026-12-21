// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../query-client.ts";
import { providerProps } from "../../theme.ts";
import { ConnectionsSection } from "./connections.tsx";

// The first render of Mantine components is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("../workspaces.tsx", () => ({
  useWorkspaceId: () => "b1",
  useCurrentWorkspace: () => ({ id: "b1", role: "owner" }),
}));

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const connection = (id: string, aspspName: string, daysRemaining: number) => ({
  id,
  aspspName,
  aspspCountry: "DE",
  status: "active",
  validUntil: "2027-02-01T00:00:00.000Z",
  daysRemaining,
  syncSchedule: "twice_daily",
  healthcheckUrl: null,
  healthcheckConfigured: false,
  lastSyncedAt: "2026-11-20T06:00:00.000Z",
  lastError: null,
  bankAccounts: [
    {
      id: `${id}-a`,
      remoteUid: "r",
      iban: "DE89370400440532013000",
      name: "Girokonto",
      currency: "EUR",
      accountId: "acc1",
      accountName: "Giro",
      importFrom: null,
      suggestedImportFrom: null,
      vanishedAt: null,
    },
  ],
});

const runs = Array.from({ length: 5 }, (_, i) => ({
  id: `run${i}`,
  connectionId: "c1",
  trigger: "scheduled",
  status: "succeeded",
  startedAt: `2026-11-${String(20 - i).padStart(2, "0")}T06:00:00.000Z`,
  finishedAt: null,
  error: null,
  stats: { accounts: [{ fetched: 1, imported: i, matched: 0, skipped: 0 }] },
}));

let fakeConnections: unknown[] = [];
const syncCalls: string[] = [];

const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://localhost").pathname;
  if (path === "/api/workspaces/b1/bank/credentials") {
    return respond(200, { credentials: { applicationId: "app" }, redirectUrl: "x" });
  }
  if (path === "/api/workspaces/b1/bank/connections") {
    return respond(200, { connections: fakeConnections });
  }
  const sync = path.match(/connections\/([^/]+)\/sync$/);
  if (sync?.[1]) {
    syncCalls.push(sync[1]);
    return respond(200, { run: { ...runs[0], status: "succeeded" } });
  }
  if (path.endsWith("/runs")) return respond(200, { runs });
  if (path === "/api/workspaces/b1/accounts") return respond(200, { accounts: [] });
  return respond(404, {});
});

beforeEach(() => {
  fakeConnections = [connection("c1", "Sparkasse", 42), connection("c2", "DKB", 3)];
  syncCalls.length = 0;
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

const renderSection = () =>
  render(
    <MantineProvider {...providerProps} env="test">
      <QueryClientProvider client={queryClient}>
        <ConnectionsSection />
      </QueryClientProvider>
    </MantineProvider>,
  );

describe("bank connection list", () => {
  it("shows one compact row per connection with a renew button, settings folded away", async () => {
    renderSection();
    const row = (await screen.findByText("Sparkasse")).closest("tr") as HTMLElement;
    expect(within(row).getByText("Girokonto")).toBeTruthy();
    expect(within(row).getByText("Giro")).toBeTruthy();
    expect(within(row).getByText("noch 42 Tage")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Erneuern" })).toBeTruthy();
    expect(screen.getByText("noch 3 Tage")).toBeTruthy();
    expect(screen.queryByText("Automatischer Import")).toBeNull();
  });

  it("shows the status of the last import next to its time", async () => {
    fakeConnections = [
      connection("c1", "Sparkasse", 42),
      { ...connection("c2", "DKB", 3), lastError: "Bank unreachable" },
    ];
    renderSection();
    const ok = (await screen.findByText("Sparkasse")).closest("tr") as HTMLElement;
    expect(within(ok).getByText("Erfolgreich")).toBeTruthy();
    const failed = screen.getByText("DKB").closest("tr") as HTMLElement;
    expect(within(failed).getByText("Fehlgeschlagen")).toBeTruthy();
  });

  it("imports from one connection, or from all importable ones, right from the list", async () => {
    const user = userEvent.setup();
    fakeConnections = [
      connection("c1", "Sparkasse", 42),
      { ...connection("c2", "DKB", 3), status: "expired" },
      connection("c3", "ING", 30),
    ];
    renderSection();
    const row = (await screen.findByText("Sparkasse")).closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Jetzt von Sparkasse importieren" }));
    await vi.waitFor(() => expect(syncCalls).toEqual(["c1"]));

    const blocked = screen.getByText("DKB").closest("tr") as HTMLElement;
    expect(
      within(blocked)
        .getByRole("button", { name: "Jetzt von DKB importieren" })
        .hasAttribute("disabled"),
    ).toBe(true);

    syncCalls.length = 0;
    await user.click(screen.getByRole("button", { name: "Alle jetzt importieren" }));
    await vi.waitFor(() => expect(syncCalls).toEqual(["c1", "c3"]));
  });

  it("unfolds the configuration with the last three runs, the full log behind a button", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(
      await screen.findByRole("button", { name: "Einstellungen von Sparkasse anzeigen" }),
    );
    expect(await screen.findByText("Automatischer Import")).toBeTruthy();
    expect(await screen.findAllByText(/neu, 0 zugeordnet/)).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Vollständiges Protokoll" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(/neu, 0 zugeordnet/)).toHaveLength(5);
  });
});
