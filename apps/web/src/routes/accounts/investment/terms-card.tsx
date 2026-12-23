/** The stored investment terms ("Anlagedaten") at a glance, with "Bearbeiten". */
import { targetAmountOn } from "@budget-budget/core";
import { Alert, Button, Group, Paper, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import { rateDisplayText } from "../loan/percent.ts";
import { inflationOf, monthName, planTarget, schedulesAvailable } from "./model.ts";
import type { InvestmentTerms, InvestmentView } from "./queries.ts";
import { useTargetLabel } from "./target-label.ts";

export function TermsCard({
  view,
  terms,
  currency,
  canEdit,
  onEdit,
}: {
  view: InvestmentView;
  terms: InvestmentTerms | null;
  currency: string;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const { locale, money, calendarDate } = useFormat();
  const targetLabel = useTargetLabel(currency);
  const savings =
    !terms || terms.savingsMode === "schedules"
      ? t("investment.terms.fromSchedules", {
          amount: money(view.schedules.total, currency),
          day: view.schedules.day ?? "–",
        })
      : t("investment.terms.fixedSavings", {
          amount: money(terms.savingsAmount ?? 0, currency),
          day: terms.savingsDay,
        });
  const growth =
    terms && terms.savingsGrowth > 0
      ? t("investment.terms.growth", {
          rate: rateDisplayText(terms.savingsGrowth, locale),
          month: monthName(terms.savingsGrowthMonth, locale),
        })
      : undefined;
  const stored = planTarget(terms);
  const target =
    stored.kind === "amount"
      ? t("investment.terms.targetAmount", {
          amount: targetLabel(stored, targetAmountOn(stored, view.today, inflationOf(view))),
        })
      : terms?.targetKind === "date" && terms.targetDate
        ? t("investment.terms.targetDate", { date: calendarDate(terms.targetDate) })
        : t("investment.terms.targetDefault");
  const auto = !terms
    ? "–"
    : terms.expectedReturn === null
      ? t("investment.terms.autoNeedsReturn")
      : t(terms.autoBooking ? "investment.terms.autoOn" : "investment.terms.autoOff");
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={4}>{t("investment.terms.title")}</Title>
          {canEdit && (
            <Button size="xs" variant="subtle" onClick={onEdit}>
              {t("investment.terms.edit")}
            </Button>
          )}
        </Group>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <Fact
            label={t("investment.terms.expectedReturn")}
            value={
              terms?.expectedReturn !== null && terms?.expectedReturn !== undefined
                ? t("investment.terms.perYear", {
                    rate: rateDisplayText(terms.expectedReturn, locale),
                  })
                : t("investment.terms.noReturn")
            }
          />
          <Fact
            label={t("investment.terms.expectedVolatility")}
            value={
              terms?.expectedVolatility != null
                ? t("investment.terms.perYear", {
                    rate: rateDisplayText(terms.expectedVolatility, locale),
                  })
                : t("investment.terms.noReturn")
            }
          />
          <Fact label={t("investment.terms.savings")} value={savings} hint={growth} />
          <Fact label={t("investment.terms.target")} value={target} />
          <Fact
            label={t("investment.terms.booking")}
            value={
              terms
                ? t(`investment.terms.frequencies.${terms.bookingFrequency}`, {
                    day: terms.bookingDay,
                  })
                : "–"
            }
          />
          <Fact
            label={t("investment.terms.auto")}
            value={auto}
            hint={
              terms && !terms.autoBooking && view.bankLinked
                ? t("investment.terms.autoOffBank")
                : undefined
            }
          />
        </SimpleGrid>
        {terms?.savingsMode === "schedules" && !schedulesAvailable(view.schedules) && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("investment.terms.schedulesGone")}
          </Alert>
        )}
      </Stack>
    </Paper>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={500}>{value}</Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </div>
  );
}
