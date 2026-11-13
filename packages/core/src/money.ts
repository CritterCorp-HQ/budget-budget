/**
 * Money is always handled as an integer amount of the currency's minor unit
 * (e.g. cents for EUR). Never use floats for amounts. See ADR 0004.
 */
export type MinorUnits = number;

export function assertMinorUnits(value: number): asserts value is MinorUnits {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Not a safe integer amount: ${value}`);
  }
}

/** Number of decimal places of a currency's minor unit (EUR → 2, JPY → 0). */
export function currencyExponent(currency: string): number {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits as number;
}

const DECIMAL = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string such as "-12.5" (as delivered by bank APIs) into
 * minor units without going through floating point.
 */
export function parseDecimal(input: string, currency: string): MinorUnits {
  const match = DECIMAL.exec(input.trim());
  if (!match) {
    throw new SyntaxError(`Invalid decimal amount: "${input}"`);
  }
  const [, sign, whole = "0", fraction = ""] = match;
  const exponent = currencyExponent(currency);
  const significant = fraction.replace(/0+$/, "");
  if (significant.length > exponent) {
    throw new RangeError(`"${input}" has more decimals than ${currency} allows`);
  }
  const minor = Number(whole + fraction.padEnd(exponent, "0").slice(0, exponent));
  assertMinorUnits(minor);
  return sign === "-" && minor !== 0 ? -minor : minor;
}

export function formatMoney(amount: MinorUnits, currency: string, locale?: string): string {
  const exponent = currencyExponent(currency);
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
    amount / 10 ** exponent,
  );
}
