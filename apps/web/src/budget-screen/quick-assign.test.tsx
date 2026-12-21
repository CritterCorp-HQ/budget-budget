// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import { type Averages, type QuickAssign, QuickAssignMenu } from "./quick-assign.tsx";

afterEach(cleanup);

const money = (amount: number) => `${amount / 100} €`;
const averages = (months: number): Averages => ({
  months: { last3: Math.min(3, months), all: months },
  categories: {
    a: { last3: { assigned: 1000, spent: 500 }, all: { assigned: 2000, spent: 700 } },
    b: { last3: { assigned: 300, spent: 100 }, all: { assigned: 400, spent: 200 } },
  },
});
const quick = (data: Averages | undefined) =>
  ({ averages: data, request: vi.fn(), assignAverage: vi.fn() }) as unknown as QuickAssign;

const wrap = (node: React.ReactNode) =>
  render(
    <MantineProvider {...providerProps} env="test">
      {node}
    </MantineProvider>,
  );

describe("QuickAssignMenu", () => {
  it("shows the sum per option over the scope and assigns the chosen one", async () => {
    const user = userEvent.setup();
    const q = quick(averages(4));
    wrap(<QuickAssignMenu ids={["a", "b"]} quick={q} money={money} />);
    await user.click(screen.getByRole("button", { name: "Schnell zuweisen" }));
    expect(q.request).toHaveBeenCalled();
    expect(await screen.findByText("Ø zugewiesen, letzte 3 Monate")).toBeTruthy();
    expect(screen.getByText("13 €")).toBeTruthy(); // 1000 + 300
    expect(screen.getByText("6 €")).toBeTruthy(); // 500 + 100
    expect(screen.getByText("24 €")).toBeTruthy(); // 2000 + 400
    expect(screen.getByText("9 €")).toBeTruthy(); // 700 + 200
    await user.click(screen.getByText("Ø ausgegeben, gesamter Verlauf"));
    expect(q.assignAverage).toHaveBeenCalledWith("spent", "all", undefined);
  });

  it("disables the options while there is no history", async () => {
    const user = userEvent.setup();
    const q = quick(averages(0));
    wrap(<QuickAssignMenu ids={["a"]} quick={q} money={money} />);
    await user.click(screen.getByRole("button", { name: "Schnell zuweisen" }));
    expect(await screen.findByText("Noch kein Verlauf vor diesem Monat")).toBeTruthy();
    const item = screen.getByText("Ø zugewiesen, letzte 3 Monate").closest("button");
    expect(item?.hasAttribute("disabled") || item?.getAttribute("data-disabled")).toBeTruthy();
    await user.click(screen.getByText("Ø zugewiesen, letzte 3 Monate"));
    expect(q.assignAverage).not.toHaveBeenCalled();
  });

  it("waits for the averages", async () => {
    const user = userEvent.setup();
    wrap(<QuickAssignMenu ids={["a"]} quick={quick(undefined)} money={money} />);
    await user.click(screen.getByRole("button", { name: "Schnell zuweisen" }));
    expect(await screen.findByText("Lädt …")).toBeTruthy();
  });
});
