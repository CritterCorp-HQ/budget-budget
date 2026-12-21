import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { AmountInput } from "./amount-input.tsx";
import { AssignedInput } from "./budget-screen/assigned-input.tsx";
import { providerProps } from "./theme.ts";

afterEach(cleanup);

function Field({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <AmountInput label="Betrag" currency="EUR" value={value} onValueChange={setValue} />
      <button type="button">next</button>
    </>
  );
}

const field = () => screen.getByLabelText("Betrag") as HTMLInputElement;

async function typeAndLeave(text: string) {
  const user = userEvent.setup();
  render(
    <MantineProvider {...providerProps} env="test">
      <Field />
    </MantineProvider>,
  );
  await user.click(field());
  await user.type(field(), text);
  await user.tab();
  return field().value;
}

describe("AmountInput", () => {
  it("shows the result of a formula when the field is left", async () => {
    expect(await typeAndLeave("10+5")).toBe("15,00");
    cleanup();
    expect(await typeAndLeave("12,50 + 3,20")).toBe("15,70");
    cleanup();
    expect(await typeAndLeave("(150,31 * 4) / 12")).toBe("50,10");
    cleanup();
    expect(await typeAndLeave("1.234,56 - 34")).toBe("1200,56");
    cleanup();
    expect(await typeAndLeave("10 / 3")).toBe("3,33");
    cleanup();
    expect(await typeAndLeave("5 - 8")).toBe("-3,00"); // the form rejects the sign, not the field
  });

  it("leaves plain and unparsable text alone", async () => {
    expect(await typeAndLeave("12,5")).toBe("12,5");
    cleanup();
    expect(await typeAndLeave("1 / 0")).toBe("1 / 0");
    cleanup();
    expect(await typeAndLeave("12 +")).toBe("12 +");
  });
});

describe("AssignedInput", () => {
  it("commits the result of a formula with Enter", async () => {
    const user = userEvent.setup();
    const committed: number[] = [];
    render(
      <MantineProvider {...providerProps} env="test">
        <AssignedInput
          value={1000}
          currency="EUR"
          label="Zugewiesen"
          onCommit={(amount) => committed.push(amount)}
        />
      </MantineProvider>,
    );
    const input = screen.getByLabelText("Zugewiesen");
    await user.click(input);
    // The field selects its text in an animation frame after focus; typing before would be replaced.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await user.keyboard("{Control>}a{/Control}10+5{Enter}");
    expect(committed).toEqual([1500]);
  });
});
