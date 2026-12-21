// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import { FilterControl } from "./filter-control.tsx";

afterEach(cleanup);

const wrap = (node: React.ReactNode) =>
  render(
    <MantineProvider {...providerProps} env="test">
      {node}
    </MantineProvider>,
  );

describe("FilterControl", () => {
  it("offers every filter and reports the chosen one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    wrap(<FilterControl value="all" onChange={onChange} mobile={false} matches={0} />);
    for (const label of ["Alle", "Fehlbeträge", "Überzogen", "Unterfinanziert", "Verfügbar"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    await user.click(screen.getByLabelText("Fehlbeträge"));
    expect(onChange).toHaveBeenCalledWith("shortfall");
  });

  it("shows the match count only while a filter is active", () => {
    const { rerender } = wrap(
      <FilterControl value="all" onChange={vi.fn()} mobile={false} matches={3} />,
    );
    expect(screen.queryByText("3 Kategorien")).toBeNull();
    rerender(
      <MantineProvider {...providerProps} env="test">
        <FilterControl value="overspent" onChange={vi.fn()} mobile={false} matches={3} />
      </MantineProvider>,
    );
    expect(screen.getByText("3 Kategorien")).toBeTruthy();
  });

  it("uses a select on narrow screens", () => {
    wrap(<FilterControl value="shortfall" onChange={vi.fn()} mobile matches={1} />);
    expect(
      (screen.getByRole("combobox", { name: "Kategorien filtern" }) as HTMLInputElement).value,
    ).toBe("Fehlbeträge");
    expect(screen.getByText("1 Kategorie")).toBeTruthy();
  });
});
