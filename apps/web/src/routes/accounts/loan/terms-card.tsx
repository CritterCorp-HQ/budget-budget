/** The stored loan terms at a glance, with "Bearbeiten". */
import { Alert, Button, Group, Paper, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import { schedulesAvailable } from "./model.ts";
import { rateDisplayText } from "./percent.ts";
import type { LoanTerms, LoanView } from "./queries.ts";

export function TermsCard({
  view,
  terms,
  currency,
  canEdit,
  onEdit,
}: {
  view: LoanView;
  terms: LoanTerms;
  currency: string;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const { locale, money } = useFormat();
  const rate = t(terms.ratePeriod === "month" ? "loan.terms.perMonth" : "loan.terms.perYear", {
    rate: rateDisplayText(terms.interestRate, locale),
  });
  const payment =
    terms.paymentMode === "schedules"
      ? t("loan.terms.fromSchedules", {
          amount: money(view.schedules.total, currency),
          day: view.schedules.day ?? "–",
        })
      : t(terms.paymentMode === "principal" ? "loan.terms.fixedPrincipal" : "loan.terms.annuity", {
          amount: money(terms.paymentAmount ?? 0, currency),
          day: terms.paymentDay,
        });
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={4}>{t("loan.terms.title")}</Title>
          {canEdit && (
            <Button size="xs" variant="subtle" onClick={onEdit}>
              {t("loan.terms.edit")}
            </Button>
          )}
        </Group>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <Fact label={t("loan.terms.rate")} value={rate} />
          <Fact
            label={t("loan.terms.booking")}
            value={t(`loan.terms.frequencies.${terms.bookingFrequency}`, { day: terms.bookingDay })}
          />
          <Fact
            label={t("loan.terms.auto")}
            value={t(terms.autoBooking ? "loan.terms.autoOn" : "loan.terms.autoOff")}
            hint={!terms.autoBooking && view.bankLinked ? t("loan.terms.autoOffBank") : undefined}
          />
          <Fact label={t("loan.terms.payment")} value={payment} />
        </SimpleGrid>
        {terms.paymentMode === "schedules" && !schedulesAvailable(view.schedules) && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("loan.terms.schedulesGone")}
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
