/** What the loan screen derives from the server's loan view; the maths itself is in core. */
import {
  annualRate,
  type MonthlyPayment,
  type Projection,
  type ProjectionInput,
  type Resolution,
  wholeMonthsBetween,
} from "@budget-budget/core";
import type { LoanTerms, LoanView } from "./queries.ts";

/** Whether the payment mode "from scheduled payments" can be used. */
export const schedulesAvailable = (schedules: LoanView["schedules"]) =>
  schedules.monthly.length > 0 && schedules.otherCount === 0 && schedules.day !== null;

/**
 * The regular payment of the terms, or null if it can't be told (mode "from scheduled payments"
 * without usable schedules).
 */
export function monthlyPayment(
  terms: LoanTerms,
  schedules: LoanView["schedules"],
): MonthlyPayment | null {
  if (terms.paymentMode === "schedules") {
    if (!schedulesAvailable(schedules) || schedules.day === null) return null;
    return { kind: "fixed", amount: schedules.total, day: schedules.day };
  }
  if (!terms.paymentAmount) return null;
  return {
    kind: terms.paymentMode === "principal" ? "principal" : "fixed",
    amount: terms.paymentAmount,
    day: terms.paymentDay,
  };
}

/** The input of the projection, or null without terms, payment or interest start. */
export function projectionInput(view: LoanView): ProjectionInput | null {
  const { terms, accruedFrom } = view;
  if (!terms || !accruedFrom) return null;
  const payment = monthlyPayment(terms, view.schedules);
  if (!payment) return null;
  return {
    today: view.today,
    debt: Math.max(0, -view.balance),
    annualRate: annualRate(terms.interestRate, terms.ratePeriod),
    booking: { frequency: terms.bookingFrequency, day: terms.bookingDay },
    accruedFrom,
    payment,
  };
}

/** Monthly up to five years remaining, yearly beyond (and when the loan never ends). */
export function defaultResolution(today: string, projection: Projection): Resolution {
  if (!projection.payoffDate) return "year";
  return wholeMonthsBetween(today, projection.payoffDate) <= 60 ? "month" : "year";
}
