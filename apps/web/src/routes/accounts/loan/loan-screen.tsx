/**
 * The loan screen's top part (docs/domain/loans.md): key figures, repayment projection, planner
 * and loan terms. The register follows below it (mounted by the register page).
 */
import {
  applyScenario,
  interestFor,
  type MonthKey,
  projectLoan,
  type Scenario,
  wholeMonthsBetween,
} from "@budget-budget/core";
import { Alert, Button, Paper, SimpleGrid, Skeleton, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheckFilled } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import styles from "../accounts.module.css";
import type { Account } from "../queries.ts";
import { projectionInput } from "./model.ts";
import { Planner } from "./planner.tsx";
import { ProjectionPanel } from "./projection-panel.tsx";
import { loanQuery } from "./queries.ts";
import { termText } from "./term-text.ts";
import { TermsCard } from "./terms-card.tsx";
import { LoanTermsDialog, type PaymentPrefill } from "./terms-dialog.tsx";

export function LoanSections({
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
  const { money, month } = useFormat();
  const query = useQuery(loanQuery(workspaceId, account.id));
  const view = query.data;
  const [scenario, setScenario] = useState<Scenario | undefined>();
  const [editing, setEditing] = useState(false);

  const input = useMemo(() => (view && !view.closed ? projectionInput(view) : null), [view]);
  const current = useMemo(() => (input ? projectLoan(input) : null), [input]);
  const scenarioProjection = useMemo(
    () => (input && scenario ? projectLoan(applyScenario(input, scenario)) : undefined),
    [input, scenario],
  );

  if (query.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
        {t("loan.loadFailed")}
      </Alert>
    );
  if (!view) return <Skeleton height={160} />;

  const debt = Math.max(0, -view.balance);
  const terms = view.terms;
  const paidOff = debt === 0;

  // What the payment modes start from when the user switches from the schedules.
  const firstPayment = current?.steps.find((s) => s.payment > 0)?.payment ?? null;
  const prefill: PaymentPrefill = {
    payment: firstPayment,
    principal:
      firstPayment !== null && input
        ? Math.max(0, firstPayment - interestFor(input.debt, input.annualRate, 30))
        : null,
  };

  return (
    <Stack gap="md">
      <Paper withBorder p="md">
        <Stack gap="sm">
          <div>
            <Text size="xs" c="dimmed">
              {t("loan.header.debt")}
            </Text>
            <Title order={2}>{money(debt, currency)}</Title>
          </div>
          {paidOff && (
            <Text className={styles.status} bg="success.6">
              <IconCircleCheckFilled size={16} />
              {t("loan.header.paidOff")}
            </Text>
          )}
          {current && !paidOff && (
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
              <Figure
                label={t("loan.header.term")}
                value={
                  current.payoffDate
                    ? termText(t, wholeMonthsBetween(view.today, current.payoffDate))
                    : t("loan.header.never")
                }
              />
              <Figure
                label={t("loan.header.payoff")}
                value={current.payoffDate ? month(current.payoffDate.slice(0, 7) as MonthKey) : "–"}
              />
              <Figure
                label={t("loan.header.interest")}
                value={current.neverEnds ? "–" : money(current.totalInterest, currency)}
              />
              <Figure
                label={t("loan.header.payments")}
                value={current.neverEnds ? "–" : money(current.totalPayments, currency)}
              />
            </SimpleGrid>
          )}
          {view.closed && (
            <Text size="sm" c="dimmed">
              {t("loan.closedNote")}
            </Text>
          )}
        </Stack>
      </Paper>

      {!view.closed && !terms && (
        <Paper withBorder p="md">
          <Stack gap="xs" align="flex-start">
            <Title order={4}>{t("loan.noTerms.title")}</Title>
            <Text size="sm" c="dimmed">
              {t("loan.noTerms.body")}
            </Text>
            {canEdit && (
              <Button onClick={() => setEditing(true)}>{t("loan.noTerms.action")}</Button>
            )}
          </Stack>
        </Paper>
      )}

      {!view.closed && terms && !input && (
        <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
          {t("loan.noPayment")}
        </Alert>
      )}

      {input && current && !paidOff && (
        <>
          <ProjectionPanel
            today={view.today}
            currency={currency}
            current={current}
            scenario={scenarioProjection}
          />
          <Planner
            workspaceId={workspaceId}
            input={input}
            current={current}
            scenarioProjection={scenarioProjection}
            onScenario={setScenario}
            currency={currency}
          />
        </>
      )}

      {terms && (
        <TermsCard
          view={view}
          terms={terms}
          currency={currency}
          canEdit={canEdit}
          onEdit={() => setEditing(true)}
        />
      )}

      {editing && (
        <LoanTermsDialog
          workspaceId={workspaceId}
          accountId={account.id}
          currency={currency}
          view={view}
          prefill={prefill}
          onClose={() => setEditing(false)}
        />
      )}
    </Stack>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600}>{value}</Text>
    </div>
  );
}
