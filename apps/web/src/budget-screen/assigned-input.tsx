import { TextInput } from "@mantine/core";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountError } from "../amount-input.tsx";
import { useFormat } from "../i18n/format.ts";
import shared from "../theme.module.css";
import css from "./budget.module.css";
import { plainAmount } from "./data.ts";

/**
 * Inline editable assigned amount. Focus (click or Tab) selects the text; Enter saves and moves
 * to the next assigned field, Tab saves and moves on, Escape cancels. Nothing is sent when the
 * value didn't change.
 */
export function AssignedInput({
  value,
  currency,
  label,
  onCommit,
}: {
  value: number;
  currency: string;
  label: string;
  onCommit: (amount: number) => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const [draft, setDraftState] = useState<string | null>(null);
  // Mirrors `draft` for handlers that run before the next render (Enter moves focus, which blurs).
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const [invalid, setInvalid] = useState(false);

  /** Returns false (and keeps editing) if the input isn't a valid amount. */
  const commit = () => {
    const text = draftRef.current;
    if (text === null) return true;
    if (text.trim() === "") {
      setDraft(null);
      return true;
    }
    try {
      const amount = format.parseMoney(text, currency);
      setDraft(null);
      setInvalid(false);
      if (amount !== value) onCommit(amount);
      return true;
    } catch {
      setInvalid(true);
      return false;
    }
  };

  return (
    <TextInput
      data-assigned-input
      size="xs"
      inputMode="decimal"
      aria-label={label}
      error={invalid ? <AmountError message={t("budgetScreen.invalidAmount")} /> : undefined}
      variant="quiet"
      classNames={{ input: [shared.numeric, css.assigned].join(" ") }}
      fw={value < 0 ? 700 : undefined}
      value={draft ?? format.money(value, currency)}
      onFocus={(event) => {
        setDraft(plainAmount(value, currency, format.locale));
        const input = event.currentTarget;
        // After React has swapped the formatted text for the plain one.
        requestAnimationFrame(() => input.select());
      }}
      onChange={(event) => {
        setInvalid(false);
        setDraft(event.currentTarget.value);
      }}
      onBlur={() => {
        if (!commit()) {
          // Leaving with garbage: drop it instead of trapping the user.
          setDraft(null);
          setInvalid(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setDraft(null);
          setInvalid(false);
          event.currentTarget.blur();
        } else if (event.key === "Enter") {
          event.preventDefault();
          if (!commit()) return;
          const inputs = [
            ...document.querySelectorAll<HTMLInputElement>("input[data-assigned-input]"),
          ];
          const next = inputs[inputs.indexOf(event.currentTarget) + 1];
          if (next) next.focus();
          else event.currentTarget.blur();
        }
      }}
    />
  );
}
