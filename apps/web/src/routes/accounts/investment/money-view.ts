/** Whether the projection is shown in nominal amounts or in today's purchasing power. */
export const MONEY_VIEWS = ["nominal", "real"] as const;
export type MoneyView = (typeof MONEY_VIEWS)[number];
