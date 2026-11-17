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

export function formatMoney(
  amount: MinorUnits,
  currency: string,
  locale?: string,
  options: { trimWholeFraction?: boolean } = {},
): string {
  const exponent = currencyExponent(currency);
  // "100 €" instead of "100,00 €" for whole amounts, if asked for.
  const whole = options.trimWholeFraction && amount % 10 ** exponent === 0;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    ...(whole && { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  }).format(amount / 10 ** exponent);
}

/** Decimal separator of a locale, restricted to the two characters people actually type. */
function decimalSeparator(locale: string): "." | "," {
  const part = new Intl.NumberFormat(locale)
    .formatToParts(1.1)
    .find((p) => p.type === "decimal")?.value;
  return part === "," ? "," : ".";
}

function currencyTokens(currency: string, locale: string): string[] {
  const tokens = new Set([currency.toUpperCase()]);
  for (const [loc, currencyDisplay] of [
    [locale, "symbol"],
    ["en", "symbol"],
    [locale, "narrowSymbol"],
  ] as const) {
    const part = new Intl.NumberFormat(loc, { style: "currency", currency, currencyDisplay })
      .formatToParts(1)
      .find((p) => p.type === "currency");
    if (part) tokens.add(part.value);
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "_" marks a space or apostrophe used as digit grouping ("1 234,56", "1'234.56").
const GROUPED_INTEGER = /^\d{1,3}(?:([.,_])\d{3}(?:\1\d{3})*)$/;

/** Matches the currency's symbol/code spellings that may be typed around an amount. */
export function currencyTokenPattern(currency: string, locale: string): RegExp {
  return new RegExp(currencyTokens(currency, locale).map(escapeRegExp).join("|"), "gi");
}

/**
 * Parses an amount as a person types it, for the given locale, into minor units
 * without going through floating point.
 *
 * Accepted: surrounding whitespace, the currency's sign or code (`€`, `EUR`) before or after,
 * a leading `+`, `-` or `−`, and the number formats of {@link parseLocaleNumber}.
 *
 * Throws `SyntaxError` for garbage or ambiguous input and `RangeError` for more decimals than the
 * currency has (or an unsafe amount), like `parseDecimal`. Expressions such as `12,50 + 3,20` are
 * handled by `evaluateAmount` (formula.ts), which builds on the same number rules.
 */
export function parseAmountInput(input: string, currency: string, locale: string): MinorUnits {
  let text = input.replace(currencyTokenPattern(currency, locale), " ").trim();
  let sign = "";
  if (/^[+\-−]/.test(text)) {
    sign = text[0] === "+" ? "" : "-";
    text = text.slice(1).trim();
  }
  return parseDecimal(`${sign}${parseLocaleNumber(text, locale)}`, currency);
}

/**
 * Reads the digits of a number as typed in a locale ("1.234,56", "12,-", ",5"), without sign or
 * currency, and returns it as a canonical decimal string `"1234.56"`. Any number of decimals is
 * kept; the caller decides what the currency allows.
 *
 * Separators: the locale's decimal separator is the decimal point. If both `.` and `,` occur,
 * the last one is the decimal point and the other must be proper thousands grouping. If only the
 * *other* (non-locale) separator occurs, it is read as grouping when it repeats or is followed by
 * exactly three digits after a valid leading group (`de`: `1.234` → 1234, `1.234.567`), and
 * rejected as ambiguous otherwise (`de`: `12.50`, `en`: `12,50`) rather than guessed. Spaces and
 * apostrophes between digits are grouping. The bookkeeping shorthand `12,-` means whole units.
 *
 * Throws `SyntaxError` for garbage or ambiguous input.
 */
export function parseLocaleNumber(input: string, locale: string): string {
  const invalid = () => new SyntaxError(`Invalid number: "${input}"`);
  let text = input.trim();

  // "12,-" / "12.--": whole units, no decimals.
  const dash = /^(.*\d)[.,][-–—]+$/.exec(text);
  if (dash) text = dash[1] as string;

  text = text.replace(/(?<=\d)[\s  '’](?=\d)/g, "_");
  if (!/^[\d.,_]+$/.test(text)) throw invalid();

  const dot = text.split(".").length - 1;
  const comma = text.split(",").length - 1;
  const localeDecimal = decimalSeparator(locale);
  let decimal: string | null = null;
  if (dot > 0 && comma > 0) {
    decimal = text.lastIndexOf(".") > text.lastIndexOf(",") ? "." : ",";
  } else if (dot > 0 || comma > 0) {
    const only = dot > 0 ? "." : ",";
    const count = Math.max(dot, comma);
    if (only === localeDecimal) {
      if (count > 1) throw invalid();
      decimal = only;
    } else if (count === 1 && !new RegExp(`^\\d{1,3}${escapeRegExp(only)}\\d{3}$`).test(text)) {
      throw invalid(); // e.g. "12.50" in German: decimal point or grouping? Don't guess.
    }
  }

  let whole = text;
  let fraction = "";
  if (decimal !== null) {
    const at = text.lastIndexOf(decimal);
    whole = text.slice(0, at);
    fraction = text.slice(at + 1);
  }
  if (!/^\d*$/.test(fraction)) throw invalid();
  if (whole === "" && fraction === "") throw invalid();
  if (!/^\d*$/.test(whole)) {
    if (!GROUPED_INTEGER.test(whole)) throw invalid();
    whole = whole.replace(/[.,_]/g, "");
  }
  return `${whole || "0"}${fraction ? `.${fraction}` : ""}`;
}
