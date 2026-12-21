// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../../theme.ts";
import { RowTags, TagBadge, type TagRef } from "./tag-ui.tsx";

// The first render of Mantine components is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("../workspaces.tsx", () => ({ useWorkspaceId: () => "budget-1" }));

const tag = (name: string, color = "#228be6"): TagRef => ({ id: `id-${name}`, name, color });
const stored = [
  { ...tag("Steuer"), count: 1 },
  { ...tag("Urlaub", "#fab005"), count: 2 },
];

const calls: { method: string; path: string; body: unknown }[] = [];
const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname;
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path, body });
  if (path === "/api/workspaces/budget-1/tags" && method === "GET") {
    return respond(200, { tags: stored });
  }
  if (path === "/api/workspaces/budget-1/tags" && method === "POST") {
    return respond(201, { id: "id-new", name: body.name, color: "#40c057", count: 0 });
  }
  if (path.endsWith("/tags") && method === "PUT") return respond(200, { tags: [] });
  return respond(404, {});
});

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRow(props: Partial<Parameters<typeof RowTags>[0]> = {}) {
  const onFilter = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MantineProvider {...providerProps} env="test">
        <RowTags
          transactionId="tx-1"
          tags={[]}
          canEdit
          pending={false}
          onFilter={onFilter}
          {...props}
        />
      </MantineProvider>
    </QueryClientProvider>,
  );
  return { onFilter };
}

describe("TagBadge", () => {
  it("picks the text colour by contrast", () => {
    render(
      <MantineProvider {...providerProps} env="test">
        <TagBadge tag={tag("hell", "#fab005")} />
        <TagBadge tag={tag("dunkel", "#4c6ef5")} />
      </MantineProvider>,
    );
    const badge = (name: string) => screen.getByText(name).closest(".mantine-Badge-root");
    expect((badge("hell") as HTMLElement).style.color).toBe("rgb(0, 0, 0)");
    expect((badge("dunkel") as HTMLElement).style.color).toBe("rgb(255, 255, 255)");
  });
});

describe("RowTags", () => {
  it("shows three badges and the rest as +N, a click on a badge filters by it", async () => {
    const user = userEvent.setup();
    const names = ["Apfel", "Birne", "Kirsche", "Pflaume", "Quitte"];
    const { onFilter } = renderRow({ tags: names.map((name) => tag(name)), canEdit: false });
    for (const name of names.slice(0, 3)) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByText("Pflaume")).toBeNull();
    expect(screen.getByText("+2")).toBeTruthy();

    await user.click(screen.getByText("Birne"));
    expect(onFilter).toHaveBeenCalledWith("id-Birne");
  });

  it("lists the hidden tags in a popover, also for viewers", async () => {
    const user = userEvent.setup();
    renderRow({ tags: ["A", "B", "C", "D"].map((name) => tag(name)), canEdit: false });
    await user.click(screen.getByText("+1"));
    expect(within(await screen.findByRole("dialog")).getByText("D")).toBeTruthy();
  });

  it("shows no editing control to viewers, nor to rows the server doesn't know yet", () => {
    renderRow({ tags: [tag("Urlaub")], canEdit: false });
    expect(screen.queryByLabelText("Tags bearbeiten")).toBeNull();
    cleanup();
    renderRow({ tags: [], canEdit: true, pending: true });
    expect(screen.queryByLabelText("Tags bearbeiten")).toBeNull();
    cleanup();
    renderRow({ tags: [], canEdit: false });
    expect(screen.queryByTestId("row-tags")).toBeNull();
  });

  it("sets the tags from the popover through the tags endpoint", async () => {
    const user = userEvent.setup();
    renderRow({ tags: [tag("Steuer")] });
    await user.click(screen.getByLabelText("Tags bearbeiten"));
    await user.click(await screen.findByRole("combobox"));
    await user.click(await screen.findByText("Urlaub"));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        path: "/api/workspaces/budget-1/transactions/tx-1/tags",
        body: { tagIds: ["id-Steuer", "id-Urlaub"] },
      }),
    );
    // Only the tags endpoint: the transaction itself is not touched.
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("creates a missing tag on the spot and assigns it", async () => {
    const user = userEvent.setup();
    renderRow({ tags: [] });
    await user.click(screen.getByLabelText("Tags bearbeiten"));
    await user.type(await screen.findByPlaceholderText("Tags hinzufügen"), "Neu");
    await user.click(await screen.findByText("+ Tag „Neu“ anlegen"));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/api/workspaces/budget-1/tags",
        body: { name: "Neu" },
      }),
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        path: "/api/workspaces/budget-1/transactions/tx-1/tags",
        body: { tagIds: ["id-new"] },
      }),
    );
  });
});
