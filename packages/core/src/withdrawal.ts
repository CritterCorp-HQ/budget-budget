/**
 * The withdrawal plan of an investment or savings account (docs/adr/0104-withdrawal-plan-and-taxes.md):
 * monthly withdrawals after German taxes on capital gains, how long the money lasts and what
 * remains, or the amount that uses it up in a given time.
 *
 * Amounts are integer minor units, rates integer millionths of a percent; fractions of amounts are
 * computed in exact BigInt arithmetic and rounded half up. It is an estimate, not a tax return.
 */
import { grownAmount, returnFor } from "./investment.ts";
import { RATE_PER_PERCENT } from "./loan.ts";
import { addMonthsClamped } from "./recurrence.ts";

/**
 * How the account is taxed: a fund is taxed on the gain share of what is sold (`equity`, `mixed`
 * and `fund` differ in the partial exemption), interest is taxed when it is credited.
 */
export const TAX_KINDS = ["equity", "mixed", "fund", "interest"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];

/** Teilfreistellung in percent of a private investor. */
export const PARTIAL_EXEMPTION: Record<TaxKind, number> = {
  equity: 30,
  mixed: 15,
  fund: 0,
  interest: 0,
};

/** Church tax in percent of the income tax. */
export const CHURCH_TAX_RATES = [0, 8, 9] as const;
export type ChurchTax = (typeof CHURCH_TAX_RATES)[number];

/** Sparer-Pauschbetrag of one person per year, minor units of a euro. */
export const DEFAULT_SAVER_ALLOWANCE = 100_000;
/** Basiszins of 2026 (BMF, 13 January 2026), used for the Vorabpauschale. */
export const DEFAULT_BASE_RATE = 3_200_000;
/** A plan that is not used up by then "lasts". */
export const MAX_WITHDRAWAL_YEARS = 60;

export interface TaxSettings {
  kind: TaxKind;
  churchTax: ChurchTax;
  /** The part of the saver's allowance that is free for this account, per calendar year. */
  allowance: number;
  /** Basiszins for the Vorabpauschale of funds; 0: none (e.g. a distributing fund). */
  baseRate: number;
}

const HUNDRED_PERCENT = 100 * RATE_PER_PERCENT;

/** `value × numerator / denominator`, half up; all non-negative. */
const mulDiv = (value: number, numerator: number, denominator: number): number => {
  const d = BigInt(denominator);
  return Number((2n * BigInt(value) * BigInt(numerator) + d) / (2n * d));
};

/**
 * Abgeltungsteuer 25 % plus 5.5 % solidarity surcharge, with church tax on the reduced base
 * `25 % / (1 + 0.25 × church)` (§ 32d (1) EStG), as a fraction.
 */
export function taxFraction(churchTax: ChurchTax): { numerator: number; denominator: number } {
  return { numerator: 1055 + 10 * churchTax, denominator: 10 * (400 + churchTax) };
}

const taxOn = (taxable: number, churchTax: ChurchTax) => {
  const { numerator, denominator } = taxFraction(churchTax);
  return mulDiv(taxable, numerator, denominator);
};

/** The taxable part of a sale or of income after the partial exemption. */
const exempted = (amount: number, kind: TaxKind) =>
  mulDiv(amount, 100 - PARTIAL_EXEMPTION[kind], 100);

/**
 * The sale whose proceeds after tax are `net`, out of a value of `value` of which `gain` is profit,
 * with `allowance` still free. Exact up to rounding: the difference to `net` is the tax.
 */
export function grossForNet(
  net: number,
  value: number,
  gain: number,
  allowance: number,
  tax: Pick<TaxSettings, "kind" | "churchTax">,
): number {
  if (value <= 0 || gain <= 0) return net;
  const taxableOf = (gross: number) => exempted(mulDiv(gross, gain, value), tax.kind);
  if (taxableOf(net) <= allowance) return net;
  // gross − t × (gross × share − allowance) = net, share = gain/value × (100 − exemption)/100
  const { numerator, denominator } = taxFraction(tax.churchTax);
  const scale = BigInt(value) * 100n;
  const top = (BigInt(net) * BigInt(denominator) - BigInt(allowance) * BigInt(numerator)) * scale;
  const bottom =
    BigInt(denominator) * scale -
    BigInt(numerator) * BigInt(gain) * BigInt(100 - PARTIAL_EXEMPTION[tax.kind]);
  return Number((2n * top + bottom) / (2n * bottom));
}

export interface WithdrawalInput {
  /** The date of the first withdrawal; then monthly. */
  start: string;
  /** The value on that day. */
  value: number;
  /** What was paid in for it (the acquisition costs); the rest is gain. */
  basis: number;
  /** Effective return per year during the withdrawals. */
  rate: number;
  /** What should arrive each month after tax. */
  net: number;
  /** The withdrawal grows by this once a year (keeping up with prices); 0 or less: constant. */
  increase: number;
  tax: TaxSettings;
}

export interface WithdrawalStep {
  date: string;
  /** Sold or taken out. */
  gross: number;
  /** What arrives. */
  net: number;
  /** All tax paid on this date, including the one on interest or the Vorabpauschale. */
  tax: number;
  /** The return since the previous step. */
  gain: number;
  /** The value after this date. */
  value: number;
}

export interface WithdrawalPlan {
  steps: WithdrawalStep[];
  /** How many months the full amount is paid. */
  months: number;
  /** False: there is still money after {@link MAX_WITHDRAWAL_YEARS} years. */
  depleted: boolean;
  totalNet: number;
  totalTax: number;
}

/**
 * Month by month: in January the Vorabpauschale of the previous year, then the return of the month,
 * then the withdrawal. Ends when the value is used up or after `maxMonths`.
 */
export function planWithdrawals(
  input: WithdrawalInput,
  maxMonths: number = MAX_WITHDRAWAL_YEARS * 12,
): WithdrawalPlan {
  const { tax, rate } = input;
  const fund = tax.kind !== "interest";
  let value = Math.max(0, input.value);
  let basis = Math.max(0, input.basis);
  let year = input.start.slice(0, 4);
  let allowance = tax.allowance;
  // For the Vorabpauschale: what the year started with, its returns and how long it has lasted.
  let yearStart = value;
  let yearGain = 0;
  let yearMonths = 0;

  const steps: WithdrawalStep[] = [];
  let months = 0;
  let totalNet = 0;
  let totalTax = 0;

  /** Tax on income of `amount`, using up the allowance first. */
  const taxIncome = (amount: number) => {
    const free = Math.min(amount, allowance);
    allowance -= free;
    return taxOn(amount - free, tax.churchTax);
  };

  for (let i = 0; i < maxMonths && value > 0; i++) {
    const date = addMonthsClamped(input.start, i);
    let paid = 0;
    if (date.slice(0, 4) !== year) {
      year = date.slice(0, 4);
      allowance = tax.allowance;
      if (fund && tax.baseRate > 0) {
        // 70 % of the base interest on the value held, at most what it gained (§ 18 InvStG).
        const held = Math.min(yearStart, value);
        const basic = mulDiv(mulDiv(held, tax.baseRate, HUNDRED_PERCENT), 7 * yearMonths, 120);
        const lumpSum = Math.max(0, Math.min(basic, yearGain));
        const due = Math.min(value, taxIncome(exempted(lumpSum, tax.kind)));
        basis += lumpSum;
        value -= due;
        paid += due;
      }
      yearStart = value;
      yearGain = 0;
      yearMonths = 0;
    }

    let gain = 0;
    if (i > 0) {
      gain = returnFor(value, rate, 30);
      value += gain;
      yearGain += gain;
      yearMonths++;
      if (!fund && gain > 0) {
        const due = taxIncome(gain);
        value -= due;
        paid += due;
      }
    }

    const wanted = grownAmount(input.net, input.increase, Math.floor(i / 12));
    const profit = fund ? Math.max(0, value - basis) : 0;
    let gross = grossForNet(wanted, value, profit, allowance, tax);
    const full = gross <= value;
    gross = Math.min(gross, value);
    const taxable = fund && value > 0 ? exempted(mulDiv(gross, profit, value), tax.kind) : 0;
    const free = Math.min(taxable, allowance);
    allowance -= free;
    // When the full amount is paid, the difference to it is the tax (no rounding gap).
    const saleTax = full ? gross - wanted : taxOn(taxable - free, tax.churchTax);
    const net = gross - saleTax;
    if (value > 0) basis -= mulDiv(basis, gross, value);
    value -= gross;
    paid += saleTax;

    if (full && wanted > 0) months++;
    totalNet += net;
    totalTax += paid;
    steps.push({ date, gross, net, tax: paid, gain, value });
  }

  return { steps, months, depleted: value <= 0, totalNet, totalTax };
}

/**
 * The highest monthly amount (in the money of the first withdrawal) that is paid in full for
 * `years` years. 0 if there is nothing to withdraw.
 */
export function withdrawalForYears(input: Omit<WithdrawalInput, "net">, years: number): number {
  const months = Math.min(Math.max(1, years), MAX_WITHDRAWAL_YEARS) * 12;
  let low = 0;
  let high = Math.max(0, input.value);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (planWithdrawals({ ...input, net: mid }, months).months >= months) low = mid;
    else high = mid - 1;
  }
  return low;
}

export interface WithdrawalYear {
  year: string;
  net: number;
  tax: number;
  gain: number;
  /** The value at the end of the year. */
  value: number;
}

export function withdrawalYears(steps: readonly WithdrawalStep[]): WithdrawalYear[] {
  const years = new Map<string, WithdrawalYear>();
  for (const step of steps) {
    const year = step.date.slice(0, 4);
    const row = years.get(year) ?? { year, net: 0, tax: 0, gain: 0, value: 0 };
    row.net += step.net;
    row.tax += step.tax;
    row.gain += step.gain;
    row.value = step.value;
    years.set(year, row);
  }
  return [...years.values()];
}
