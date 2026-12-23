/**
 * The screen of an investment or savings account (docs/domain/investments.md): key figures,
 * projection, simulator and the investment terms. The register follows below it (mounted by the
 * register page).
 */
import {
  activeTarget,
  applyInvestmentScenario,
  type InvestmentProjectionInput,
  type InvestmentScenario,
  investmentRange,
  type MonthKey,
  projectInvestment,
  rangeOn,
  realProjection,
  realRange,
  targetAmountOn,
} from "@budget-budget/core";
import { Alert, Button, Paper, SimpleGrid, Skeleton, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheckFilled } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import { rateDisplayText } from "../loan/percent.ts";
import { useStoredChoice } from "../loan/stored-choice.ts";
import type { Account } from "../queries.ts";
import {
  inflationOf,
  monthReached,
  planTarget,
  projectionInput,
  type RateSource,
  usedReturn,
  usedVolatility,
} from "./model.ts";
import { MONEY_VIEWS } from "./money-view.ts";
import { ProjectionPanel } from "./projection-panel.tsx";
import { investmentQuery } from "./queries.ts";
import { RealReturn } from "./real-return.tsx";
import { Simulator } from "./simulator.tsx";
import { useTargetLabel } from "./target-label.ts";
import { TermsCard } from "./terms-card.tsx";
import { InvestmentTermsDialog } from "./terms-dialog.tsx";
import { WithdrawalPanel } from "./withdrawal-panel.tsx";

export function InvestmentSections({
  workspaceId,
  account,
  currency,
  canEdit,
}: {
  workspaceId: string;
  account: Account;
  currency: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { money, locale, month, calendarDate } = useFormat();
  const query = useQuery(investmentQuery(workspaceId, account.id));
  const view = query.data;
  const [scenario, setScenario] = useState<InvestmentScenario | undefined>();
  const [editing, setEditing] = useState(false);
  const [moneyView, setMoneyView] = useStoredChoice("bb.investment.money", MONEY_VIEWS, "nominal");
  const real = moneyView === "real";
  const targetLabel = useTargetLabel(currency);

  const input = useMemo(() => (view && !view.closed ? projectionInput(view) : null), [view]);
  const plan = useMemo(() => (input ? projectInvestment(input) : null), [input]);
  const scenarioProjection = useMemo(
    () =>
      input && scenario ? projectInvestment(applyInvestmentScenario(input, scenario)) : undefined,
    [input, scenario],
  );

  // In today's purchasing power everything derived from the projection is converted.
  const shown = useMemo(() => {
    const flows = view?.contributions ?? [];
    const convert = (projection: typeof plan) =>
      view && real && projection
        ? realProjection(
            projection,
            { today: view.today, balance: view.balance, contributions: flows },
            inflationOf(view),
          )
        : null;
    const realPlan = convert(plan);
    return {
      plan: realPlan?.projection ?? plan,
      scenario: convert(scenarioProjection ?? null)?.projection ?? scenarioProjection,
      contributed: realPlan?.contributed ?? view?.contributed ?? 0,
    };
  }, [view, real, plan, scenarioProjection]);

  // The range around the plan and around the scenario, in the money shown.
  const volatility = view ? usedVolatility(view) : null;
  const planRange = useRange(input, volatility?.rate);
  const scenarioInput = useMemo(
    () => (input && scenario ? applyInvestmentScenario(input, scenario) : null),
    [input, scenario],
  );
  const scenarioRange = useRange(scenarioInput, volatility?.rate);
  const shownRanges = useMemo(() => {
    const convert = (range: typeof planRange) =>
      view && real && range ? realRange(range, view.today, inflationOf(view)) : range;
    return { plan: convert(planRange), scenario: convert(scenarioRange) };
  }, [view, real, planRange, scenarioRange]);

  if (query.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
        {t("investment.loadFailed")}
      </Alert>
    );
  if (!view) return <Skeleton height={160} />;

  const terms = view.terms;
  const used = usedReturn(view);
  const gain = view.balance - view.contributed;
  const gainPercent =
    view.contributed > 0
      ? new Intl.NumberFormat(locale, {
          style: "percent",
          maximumFractionDigits: 1,
          signDisplay: "exceptZero",
        }).format(gain / view.contributed)
      : null;

  const stored = planTarget(terms);
  const inflation = inflationOf(view);
  const reached = activeTarget(stored, view.today, view.balance, inflation).kind !== stored.kind;
  const reachedText =
    stored.kind === "amount"
      ? (() => {
          const key = monthReached(view.months, stored, inflation);
          return key ? month(key as MonthKey) : calendarDate(view.today);
        })()
      : stored.kind === "date"
        ? calendarDate(stored.date)
        : "";

  const endRange = shown.plan && shownRanges.plan && rangeOn(shownRanges.plan, shown.plan.endDate);
  const monthLabel = (date: string | null) =>
    date ? month(date.slice(0, 7) as MonthKey) : t("investment.header.never");
  const rangeHint =
    plan?.target.kind === "amount"
      ? planRange?.reached &&
        t("investment.header.reachedRange", {
          early: monthLabel(planRange.reached.early),
          late: monthLabel(planRange.reached.late),
        })
      : endRange &&
        t("investment.header.valueRange", {
          low: money(endRange.low, currency),
          high: money(endRange.high, currency),
        });
  const volatilityFigure = (label: string, rate: number | null, source: RateSource) => (
    <Figure
      label={label}
      value={
        rate === null ? t("investment.header.tooFewValues") : `${rateDisplayText(rate, locale)} %`
      }
      hint={volatility?.source === source ? t("investment.header.used") : undefined}
    />
  );

  const returnLabel = (label: string, rate: number | null, source: "expected" | "historical") => (
    <Figure
      label={label}
      value={
        rate === null
          ? t("investment.header.tooLittleHistory")
          : `${rateDisplayText(rate, locale)} %`
      }
      hint={used?.source === source ? t("investment.header.used") : undefined}
    />
  );

  return (
    <Stack gap="md">
      <Paper withBorder p="md">
        <Stack gap="sm">
          <div>
            <Text size="xs" c="dimmed">
              {t("investment.header.value")}
            </Text>
            <Title order={2}>{money(view.balance, currency)}</Title>
          </div>
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
            <Figure
              label={t("investment.header.contributed")}
              value={money(view.contributed, currency)}
            />
            <Figure
              label={t("investment.header.gain")}
              value={money(gain, currency)}
              {...(gainPercent && { hint: gainPercent })}
            />
            <div>
              {returnLabel(t("investment.header.historical"), view.historicalReturn, "historical")}
              <RealReturn
                workspaceId={workspaceId}
                accountId={account.id}
                view={view}
                canEdit={canEdit}
              />
            </div>
            {returnLabel(
              t("investment.header.expected"),
              terms?.expectedReturn ?? null,
              "expected",
            )}
            {volatilityFigure(
              t("investment.header.historicalVolatility"),
              view.historicalVolatility === null
                ? null
                : Math.round(view.historicalVolatility / 100_000) * 100_000,
              "historical",
            )}
            {terms?.expectedVolatility != null &&
              volatilityFigure(
                t("investment.header.expectedVolatility"),
                terms.expectedVolatility,
                "expected",
              )}
          </SimpleGrid>
          {plan && shown.plan && !view.closed && (
            <Figure
              label={
                plan.target.kind === "amount"
                  ? t("investment.header.reachedOn", {
                      amount: targetLabel(
                        plan.target,
                        targetAmountOn(plan.target, view.today, inflation),
                      ),
                    })
                  : t("investment.header.valueOn", { date: calendarDate(plan.endDate) })
              }
              value={
                plan.target.kind === "amount"
                  ? plan.reachedDate
                    ? month(plan.reachedDate.slice(0, 7) as MonthKey)
                    : t("investment.header.never")
                  : money(shown.plan.endValue, currency)
              }
              hint={
                [
                  real && plan.target.kind !== "amount" ? t("investment.header.inTodaysMoney") : "",
                  rangeHint || "",
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
            />
          )}
          {reached && (
            <Alert color="success" icon={<IconCircleCheckFilled size={16} />}>
              {t("investment.header.targetReached", { date: reachedText })}
            </Alert>
          )}
          {view.closed && (
            <Text size="sm" c="dimmed">
              {t("investment.closedNote")}
            </Text>
          )}
        </Stack>
      </Paper>

      {!view.closed && !used && (
        <Paper withBorder p="md">
          <Stack gap="xs" align="flex-start">
            <Title order={4}>{t("investment.noReturn.title")}</Title>
            <Text size="sm" c="dimmed">
              {t("investment.noReturn.body")}
            </Text>
            {canEdit && (
              <Button onClick={() => setEditing(true)}>{t("investment.noReturn.action")}</Button>
            )}
          </Stack>
        </Paper>
      )}

      {input && shown.plan && (
        <>
          <ProjectionPanel
            workspaceId={workspaceId}
            view={view}
            currency={currency}
            projection={shown.plan}
            scenario={shown.scenario}
            range={shownRanges.scenario ?? shownRanges.plan}
            contributed={shown.contributed}
            real={real}
            onMoneyView={(value) => setMoneyView(value)}
            canEdit={canEdit}
          />
          <Simulator
            input={input}
            plan={shown.plan}
            scenarioProjection={shown.scenario}
            range={shownRanges.scenario}
            reached={scenarioRange?.reached}
            onScenario={setScenario}
            currency={currency}
          />
        </>
      )}

      {!view.closed && (
        <WithdrawalPanel
          key={account.id}
          workspaceId={workspaceId}
          accountId={account.id}
          accountType={account.type}
          view={view}
          currency={currency}
          real={real}
          canEdit={canEdit}
        />
      )}

      <TermsCard
        view={view}
        terms={terms}
        currency={currency}
        canEdit={canEdit && !view.closed}
        onEdit={() => setEditing(true)}
      />

      {editing && (
        <InvestmentTermsDialog
          workspaceId={workspaceId}
          accountId={account.id}
          currency={currency}
          view={view}
          onClose={() => setEditing(false)}
        />
      )}
    </Stack>
  );
}

/** The Monte Carlo range of a projection; only computed with a volatility. */
function useRange(input: InvestmentProjectionInput | null, volatility: number | undefined) {
  return useMemo(
    () => (input && volatility ? investmentRange(input, volatility) : undefined),
    [input, volatility],
  );
}

function Figure({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string | undefined;
}) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600}>{value}</Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </div>
  );
}
