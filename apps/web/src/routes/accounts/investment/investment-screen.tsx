/**
 * The screen of an investment or savings account (docs/domain/investments.md): key figures,
 * projection, simulator and the investment terms. The register follows below it (mounted by the
 * register page).
 */
import {
  activeTarget,
  applyInvestmentScenario,
  type InvestmentScenario,
  type MonthKey,
  projectInvestment,
} from "@budget-budget/core";
import { Alert, Button, Paper, SimpleGrid, Skeleton, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheckFilled } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import { rateDisplayText } from "../loan/percent.ts";
import type { Account } from "../queries.ts";
import { monthReached, planTarget, projectionInput, usedReturn } from "./model.ts";
import { ProjectionPanel } from "./projection-panel.tsx";
import { investmentQuery } from "./queries.ts";
import { Simulator } from "./simulator.tsx";
import { TermsCard } from "./terms-card.tsx";
import { InvestmentTermsDialog } from "./terms-dialog.tsx";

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

  const input = useMemo(() => (view && !view.closed ? projectionInput(view) : null), [view]);
  const plan = useMemo(() => (input ? projectInvestment(input) : null), [input]);
  const scenarioProjection = useMemo(
    () =>
      input && scenario ? projectInvestment(applyInvestmentScenario(input, scenario)) : undefined,
    [input, scenario],
  );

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
  const reached = activeTarget(stored, view.today, view.balance).kind !== stored.kind;
  const reachedText =
    stored.kind === "amount"
      ? (() => {
          const key = monthReached(view.months, stored.amount);
          return key ? month(key as MonthKey) : calendarDate(view.today);
        })()
      : stored.kind === "date"
        ? calendarDate(stored.date)
        : "";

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
            {returnLabel(t("investment.header.historical"), view.historicalReturn, "historical")}
            {returnLabel(
              t("investment.header.expected"),
              terms?.expectedReturn ?? null,
              "expected",
            )}
          </SimpleGrid>
          {plan && !view.closed && (
            <Figure
              label={
                plan.target.kind === "amount"
                  ? t("investment.header.reachedOn", {
                      amount: money(plan.target.amount, currency),
                    })
                  : t("investment.header.valueOn", { date: calendarDate(plan.endDate) })
              }
              value={
                plan.target.kind === "amount"
                  ? plan.reachedDate
                    ? month(plan.reachedDate.slice(0, 7) as MonthKey)
                    : t("investment.header.never")
                  : money(plan.endValue, currency)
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

      {input && plan && (
        <>
          <ProjectionPanel
            view={view}
            currency={currency}
            projection={plan}
            scenario={scenarioProjection}
          />
          <Simulator
            input={input}
            plan={plan}
            scenarioProjection={scenarioProjection}
            onScenario={setScenario}
            currency={currency}
          />
        </>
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
