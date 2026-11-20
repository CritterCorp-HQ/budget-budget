// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconPicker } from "./icon-picker.tsx";
import { TargetIndicator } from "./target-indicator.tsx";

afterEach(cleanup);

const wrap = (node: React.ReactNode) =>
  render(<MantineProvider env="test">{node}</MantineProvider>);

describe("IconPicker", () => {
  it("picks a common emoji", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    wrap(<IconPicker icon={null} name="Miete" onChange={onChange} />);
    await user.click(screen.getByLabelText("Symbol von Miete ändern"));
    await user.click(await screen.findByRole("button", { name: "🏠" }));
    expect(onChange).toHaveBeenCalledWith("🏠");
  });

  it("takes an emoji typed or pasted into the field, ignores other text", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    wrap(<IconPicker icon={null} name="Miete" onChange={onChange} />);
    await user.click(screen.getByLabelText("Symbol von Miete ändern"));
    const input = await screen.findByLabelText("Emoji");
    await user.type(input, "abc");
    expect(onChange).not.toHaveBeenCalled();
    await user.clear(input);
    await user.paste("🎬");
    expect(onChange).toHaveBeenCalledWith("🎬");
  });

  it("removes the current icon", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    wrap(<IconPicker icon="🏠" name="Miete" onChange={onChange} />);
    await user.click(screen.getByLabelText("Symbol von Miete ändern"));
    await user.click(await screen.findByRole("button", { name: "Symbol entfernen" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});

describe("TargetIndicator", () => {
  it("shows the progress and what is needed", () => {
    wrap(
      <TargetIndicator
        target={{
          type: "set_aside",
          amount: 15031,
          unit: "months",
          count: 3,
          due: "2026-12-01",
          needed: 5000,
          progress: 0.5,
          funded: false,
          used: false,
        }}
        money="50,00 €"
      />,
    );
    expect(screen.getByText("benötigt: 50,00 €")).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("marks a refill target that was reached and spent again", () => {
    wrap(
      <TargetIndicator
        target={{
          type: "refill",
          amount: 20000,
          unit: "months",
          count: 1,
          due: "2026-11-01",
          needed: 0,
          progress: 1,
          funded: true,
          used: true,
        }}
        money="0,00 €"
      />,
    );
    expect(screen.getByText("Ziel erreicht und diesen Monat nicht mehr relevant")).toBeTruthy();
  });
});
