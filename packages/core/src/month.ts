/** A budget month in the form "YYYY-MM". Budgets are planned per month. */
export type MonthKey = `${number}-${number}`;

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isMonthKey(value: string): value is MonthKey {
  return MONTH_KEY.test(value);
}

export function monthKeyOf(date: Date): MonthKey {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}` as MonthKey;
}

export function addMonths(month: MonthKey, delta: number): MonthKey {
  const match = MONTH_KEY.exec(month);
  if (!match) {
    throw new SyntaxError(`Invalid month: "${month}"`);
  }
  const index = Number(match[1]) * 12 + (Number(match[2]) - 1) + delta;
  const year = Math.floor(index / 12);
  const monthOfYear = String((index % 12) + 1).padStart(2, "0");
  return `${year}-${monthOfYear}` as MonthKey;
}
