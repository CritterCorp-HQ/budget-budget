/**
 * Amount fields accept simple formulas such as `12,50 + 3,20` or `(150,31 * 4) / 12`
 * (docs/domain/data-model.md, "Amount entry").
 *
 * Grammar (no `eval`): `+ - * /` (also `−`, `×`, `÷`), parentheses, unary signs, whitespace.
 * Numbers follow the locale rules of {@link parseLocaleNumber}, so `1.234,56 - 34` works in
 * German and `1,234.56 - 34` in English. The arithmetic is exact (BigInt fractions); the result is
 * rounded once, to the currency's minor unit, half away from zero.
 */
import {
  assertMinorUnits,
  currencyExponent,
  currencyTokenPattern,
  type MinorUnits,
  parseLocaleNumber,
} from "./money.ts";

/** Longest formula accepted; keeps the exact arithmetic small. */
export const MAX_FORMULA_LENGTH = 200;

type Fraction = { n: bigint; d: bigint }; // d > 0, lowest terms

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
};

function fraction(n: bigint, d: bigint): Fraction {
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return g > 1n ? { n: n / g, d: d / g } : { n, d };
}

type Token =
  | { kind: "number"; text: string }
  | { kind: "op"; op: "+" | "-" | "*" | "/" | "(" | ")" };

const OPERATORS: Record<string, "+" | "-" | "*" | "/" | "(" | ")"> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "*": "*",
  "×": "*",
  "/": "/",
  "÷": "/",
  "(": "(",
  ")": ")",
};
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isGap = (c: string | undefined) => c !== undefined && /[\s  '’]/.test(c);
const isDash = (c: string | undefined) => c === "-" || c === "–" || c === "—";

function tokenize(text: string, syntax: () => SyntaxError): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
    } else if (c in OPERATORS) {
      tokens.push({ kind: "op", op: OPERATORS[c] as "+" });
      i++;
    } else if (isDigit(c) || ((c === "," || c === ".") && isDigit(text[i + 1]))) {
      // A number: digits and separators; a space or apostrophe between digits is grouping.
      let j = i;
      while (j < text.length) {
        const d = text[j];
        if (isDigit(d) || d === "." || d === ",") j++;
        else if (isGap(d) && isDigit(text[j - 1]) && isDigit(text[j + 1])) j++;
        else break;
      }
      // "12,-": whole units.
      if ((text[j - 1] === "," || text[j - 1] === ".") && isDash(text[j])) {
        while (isDash(text[j])) j++;
      }
      tokens.push({ kind: "number", text: text.slice(i, j) });
      i = j;
    } else {
      throw syntax();
    }
  }
  return tokens;
}

/** Recursive descent over the tokens, evaluating as it goes. */
class Evaluator {
  private position = 0;
  private readonly tokens: Token[];
  private readonly locale: string;
  private readonly syntax: () => SyntaxError;

  constructor(tokens: Token[], locale: string, syntax: () => SyntaxError) {
    this.tokens = tokens;
    this.locale = locale;
    this.syntax = syntax;
  }

  run(): { value: Fraction; literal: boolean } {
    const value = this.expression();
    if (this.position !== this.tokens.length) throw this.syntax();
    // A single number with optional signs in front: nothing was calculated.
    const last = this.tokens.length - 1;
    const literal = this.tokens.every((t, k) =>
      k === last ? t.kind === "number" : t.kind === "op" && (t.op === "+" || t.op === "-"),
    );
    return { value, literal };
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private operator(...ops: string[]): string | null {
    const t = this.peek();
    if (t?.kind === "op" && ops.includes(t.op)) {
      this.position++;
      return t.op;
    }
    return null;
  }

  private expression(): Fraction {
    let left = this.term();
    for (let op = this.operator("+", "-"); op; op = this.operator("+", "-")) {
      const right = this.term();
      left = fraction(
        op === "+" ? left.n * right.d + right.n * left.d : left.n * right.d - right.n * left.d,
        left.d * right.d,
      );
    }
    return left;
  }

  private term(): Fraction {
    let left = this.unary();
    for (let op = this.operator("*", "/"); op; op = this.operator("*", "/")) {
      const right = this.unary();
      if (op === "*") left = fraction(left.n * right.n, left.d * right.d);
      else {
        if (right.n === 0n) throw new RangeError("Division by zero");
        left = fraction(left.n * right.d, left.d * right.n);
      }
    }
    return left;
  }

  private unary(): Fraction {
    const op = this.operator("+", "-");
    if (op === null) return this.primary();
    const value = this.unary();
    return op === "-" ? { n: -value.n, d: value.d } : value;
  }

  private primary(): Fraction {
    const t = this.peek();
    if (!t) throw this.syntax();
    this.position++;
    if (t.kind === "number") {
      const [whole = "0", decimals = ""] = parseLocaleNumber(t.text, this.locale).split(".");
      return fraction(BigInt(whole + decimals), 10n ** BigInt(decimals.length));
    }
    if (t.op !== "(") throw this.syntax();
    const value = this.expression();
    if (!this.operator(")")) throw this.syntax();
    return value;
  }
}

/** `n / d` rounded to an integer, halves away from zero. */
function roundHalfAwayFromZero({ n, d }: Fraction): bigint {
  const abs = n < 0n ? -n : n;
  const rounded = (2n * abs + d) / (2n * d);
  return n < 0n ? -rounded : rounded;
}

/**
 * Whether the input is a calculation (`10+5`) rather than a plain amount (`15`, `-15,00 €`).
 * False for anything that doesn't tokenize.
 */
export function isAmountFormula(input: string, currency: string, locale: string): boolean {
  if (input.length > MAX_FORMULA_LENGTH) return false;
  try {
    const tokens = tokenize(
      input.replace(currencyTokenPattern(currency, locale), " "),
      () => new SyntaxError("Invalid amount"),
    );
    const last = tokens.length - 1;
    return !tokens.every((t, k) =>
      k === last ? t.kind === "number" : t.kind === "op" && (t.op === "+" || t.op === "-"),
    );
  } catch {
    return false;
  }
}

/**
 * Evaluates what a person typed into an amount field to minor units: a plain amount
 * (`12,50`, `€ 1.234,56`, `-12,-`) or a formula (`12,50 + 3,20`, `(150,31 * 4) / 12`).
 *
 * A plain amount must be exact for the currency (more decimals than it has is a `RangeError`,
 * like `parseAmountInput`); in a formula the result is rounded once at the end, half away from
 * zero (`10 / 3` → `3,33`).
 *
 * Throws `SyntaxError` for malformed or too long input (> {@link MAX_FORMULA_LENGTH}) and
 * `RangeError` for division by zero or an unsafe result.
 */
export function evaluateAmount(input: string, currency: string, locale: string): MinorUnits {
  const syntax = () => new SyntaxError(`Invalid amount: "${input.slice(0, 40)}"`);
  if (input.length > MAX_FORMULA_LENGTH) throw syntax();
  const tokens = tokenize(input.replace(currencyTokenPattern(currency, locale), " "), syntax);
  if (tokens.length === 0) throw syntax();
  const { value, literal } = new Evaluator(tokens, locale, syntax).run();

  const scaled = fraction(value.n * 10n ** BigInt(currencyExponent(currency)), value.d);
  if (literal && scaled.d !== 1n) {
    throw new RangeError(`"${input}" has more decimals than ${currency} allows`);
  }
  const minor = Number(roundHalfAwayFromZero(scaled));
  assertMinorUnits(minor);
  return Object.is(minor, -0) ? 0 : minor;
}
