// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import { AssignDialog } from "./assign-dialog.tsx";
import { NameInput } from "./dialogs.tsx";

afterEach(cleanup);

const wrap = (node: React.ReactNode) =>
  render(
    <MantineProvider {...providerProps} env="test">
      {node}
    </MantineProvider>,
  );

describe("NameInput", () => {
  it("saves on Enter and jumps to the next name", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    wrap(
      <>
        <NameInput value="Miete" label="a" onSubmit={onSubmit} />
        <NameInput value="Essen" label="b" onSubmit={vi.fn()} />
      </>,
    );
    await user.click(screen.getByLabelText("a"));
    await user.keyboard("{Control>}a{/Control}Wohnen{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("Wohnen");
    expect(document.activeElement).toBe(screen.getByLabelText("b"));
  });

  it("reverts on Escape and ignores unchanged or empty names", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    wrap(<NameInput value="Miete" label="a" onSubmit={onSubmit} />);
    const input = screen.getByLabelText("a");
    await user.click(input);
    await user.keyboard("{Control>}a{/Control}Anderes{Escape}");
    expect((input as HTMLInputElement).value).toBe("Miete");
    await user.click(input);
    await user.keyboard("{Control>}a{/Control}{Backspace}{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("AssignDialog", () => {
  it("sets the assigned amount, formulas included", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onClose = vi.fn();
    wrap(
      <AssignDialog
        category={{ id: "c1", name: "Essen" }}
        assigned={5000}
        currency="EUR"
        onSave={onSave}
        onClose={onClose}
      />,
    );
    const input = await screen.findByLabelText("Zugewiesen");
    expect((input as HTMLInputElement).value).toBe("50,00");
    await user.clear(input);
    await user.type(input, "40+2,5");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("c1", 4250));
    expect(onClose).toHaveBeenCalled();
  });
});
