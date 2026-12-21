// @vitest-environment jsdom
import { MantineProvider, Menu } from "@mantine/core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import { InlineName } from "./dialogs.tsx";
import { RowMenu } from "./row-menu.tsx";

afterEach(cleanup);

/** What the budget screen does for a category or group row: menu "Umbenennen" -> inline name. */
function Row({ onRename }: { onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div>
      {editing ? (
        <InlineName
          initial="Essen"
          label="Name"
          onSubmit={(name) => {
            onRename(name);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <span>Essen</span>
      )}
      <RowMenu label="Essen">
        <Menu.Item onClick={() => setEditing(true)}>Umbenennen</Menu.Item>
      </RowMenu>
    </div>
  );
}

const renderRow = (onRename = vi.fn()) => {
  render(
    <MantineProvider {...providerProps} env="test">
      <Row onRename={onRename} />
    </MantineProvider>,
  );
  return onRename;
};

describe("renaming from the row menu", () => {
  it("keeps the name input open and focused after the menu closed", async () => {
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole("button"));
    await user.click(await screen.findByText("Umbenennen"));
    const input = await screen.findByRole("textbox");
    // Give the menu time to close and return focus (Mantine does that after the transition).
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByRole("textbox")).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it("saves the new name with Enter", async () => {
    const user = userEvent.setup();
    const onRename = renderRow();
    await user.click(screen.getByRole("button"));
    await user.click(await screen.findByText("Umbenennen"));
    await new Promise((r) => setTimeout(r, 300));
    await user.keyboard("{Control>}a{/Control}Lebensmittel{Enter}");
    await waitFor(() => expect(onRename).toHaveBeenCalledWith("Lebensmittel"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
