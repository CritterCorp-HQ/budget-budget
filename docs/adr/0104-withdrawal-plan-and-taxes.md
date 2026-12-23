# 0104 — Withdrawal plan and the tax model

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

The projection of ADR 0031 covers the saving phase and is gross. In the withdrawal phase taxes on
capital gains reduce what can be spent (BB-34). The app knows the balance and what was paid in,
but no securities, no purchase lots and no tax statements.

## Decision

An estimate under German tax law for a private investor, computed in `@budget-budget/core` month
by month (return, then withdrawal):

- **Withdrawals are net.** The sale is grossed up so that the wanted amount arrives. The plan
  either shows how long a monthly amount lasts (up to 60 years) or finds the highest amount that
  lasts a given number of years.
- **Rates:** 25 % flat tax plus 5.5 % solidarity surcharge (26.375 %); with church tax of 8 or
  9 % on the reduced base of § 32d (1) EStG.
- **Funds:** only the gain share of a sale is taxable, by **average cost** (value minus
  contributions), after the partial exemption (equity 30 %, mixed 15 %, others 0).
- **Vorabpauschale:** in January for the previous year: 70 % of the base interest rate on the
  value held (the lower of start and end of the year, pro rata in the first year), at most the
  year's return; taxed after the partial exemption, paid from the account, added to the
  acquisition costs. The base rate is an input (default 3.2 %, BMF for 2026); 0 switches it off.
- **Interest** (savings accounts): taxed when it is credited; withdrawals are tax-free.
- **Saver's allowance:** an input per account and calendar year (default 1,000 €), fully free in
  the first year of the plan.
- **Start:** saving goes on until the first withdrawal; the saving phase stays gross.
- **Inflation:** optionally the amount is meant in today's money and raised once a year by the
  budget's expected inflation (ADR 0102).
- The inputs are saved per account (`withdrawal_plans`); the results are computed, not stored.

## Consequences

- Average cost instead of FIFO realises less gain early on than a bank does, so early taxes are
  underestimated and later ones overestimated.
- Not modelled: losses and offsetting them, the Günstigerprüfung, taxes during the saving phase
  (Vorabpauschale, interest), changes of the law and of the base rate, social insurance.
- The range of ADR 0103 (volatility) is not applied to the withdrawal plan.
- Not derived from scheduled transfers out of the account; the amount is entered.
