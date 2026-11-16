import { TextInput, type TextInputProps } from "@mantine/core";
import { plainAmount } from "./budget-screen/data.ts";
import { useFormat } from "./i18n/format.ts";

/**
 * What an amount field shows after the user left it: a formula (`10+5`) is replaced by its result
 * (`15,00`); everything else, including text that does not parse, stays as typed (the form
 * reports it when it is submitted).
 */
export function settleAmountText(
  text: string,
  currency: string,
  format: ReturnType<typeof useFormat>,
): string {
  if (!format.isFormula(text, currency)) return text;
  try {
    return plainAmount(format.parseMoney(text, currency), currency, format.locale);
  } catch {
    return text;
  }
}

export type AmountInputProps = Omit<TextInputProps, "value" | "onChange"> & {
  currency: string;
  value: string;
  onValueChange: (value: string) => void;
};

/**
 * The text field for every money amount: accepts plain amounts and simple formulas
 * (docs/domain/data-model.md, "Amount entry") and shows the result when the field is left.
 * Parse the value with `useFormat().parseMoney`.
 */
export function AmountInput({
  currency,
  value,
  onValueChange,
  onBlur,
  ...props
}: AmountInputProps) {
  const format = useFormat();
  return (
    <TextInput
      inputMode="decimal"
      autoComplete="off"
      {...props}
      value={value}
      onChange={(event) => onValueChange(event.currentTarget.value)}
      onBlur={(event) => {
        onBlur?.(event);
        const settled = settleAmountText(value, currency, format);
        if (settled !== value) onValueChange(settled);
      }}
    />
  );
}
