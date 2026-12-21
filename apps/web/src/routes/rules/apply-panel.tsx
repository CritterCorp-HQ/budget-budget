import { categoryLabel } from "@budget-budget/core";
import {
  Alert,
  Button,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../i18n/format.ts";
import theme from "../../theme.module.css";
import { type ApplyScope, applyPreviewQuery, useApplyRules } from "./queries.ts";

/**
 * "Auf vorhandene Buchungen anwenden": previews (dry run) and applies one rule (`ruleId`) or all
 * rules (null) to imported transactions (docs/domain/data-model.md#rules).
 */
export function ApplyPanel({
  workspaceId,
  currency,
  ruleId,
  onClose,
}: {
  workspaceId: string;
  currency: string;
  ruleId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { money, calendarDate } = useFormat();
  const [scope, setScope] = useState<ApplyScope>("unreviewed");
  const preview = useQuery(applyPreviewQuery(workspaceId, ruleId, scope));
  const apply = useApplyRules(workspaceId);
  const done = apply.data;
  const data = preview.data;

  const label = (side: { categoryName: string | null; categoryIcon: string | null }) =>
    side.categoryName === null
      ? null
      : categoryLabel({ name: side.categoryName, icon: side.categoryIcon });
  const change = (before: string | null, after: string | null) =>
    before === after ? (after ?? "–") : `${before ?? "–"} → ${after ?? "–"}`;

  return (
    <Stack>
      <Stack gap={2}>
        <Title order={4}>{t("applyRules.title")}</Title>
        <Text size="sm" c="dimmed">
          {t(ruleId === null ? "applyRules.introAll" : "applyRules.intro")}
        </Text>
      </Stack>
      <SegmentedControl
        fullWidth
        aria-label={t("applyRules.scope")}
        data={[
          { value: "unreviewed", label: t("applyRules.scopeUnreviewed") },
          { value: "all", label: t("applyRules.scopeAll") },
        ]}
        value={scope}
        onChange={(v) => {
          apply.reset();
          setScope(v as ApplyScope);
        }}
      />
      {done ? (
        <Alert icon={<IconCheck size={18} />} color="success" aria-live="polite">
          {t("applyRules.done", { count: done.changed })}
        </Alert>
      ) : preview.isPending ? (
        <Loader size="sm" />
      ) : preview.isError || !data ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("applyRules.failed")}
        </Alert>
      ) : (
        <Stack gap="xs" aria-live="polite">
          <Text size="sm">
            {t("applyRules.preview", { matched: data.matched, changed: data.changed })}
          </Text>
          {data.transactions.length > 0 && (
            <Table.ScrollContainer minWidth={420} mah={260}>
              <Table verticalSpacing={4} fz="xs">
                <Table.Tbody>
                  {data.transactions.map((row) => (
                    <Table.Tr key={row.id}>
                      <Table.Td>{calendarDate(row.date)}</Table.Td>
                      <Table.Td>{row.accountName}</Table.Td>
                      <Table.Td className={theme.numeric} fw={row.amount < 0 ? 700 : undefined}>
                        {money(row.amount, currency)}
                      </Table.Td>
                      <Table.Td>
                        {change(
                          row.before.payeeName,
                          row.after.transferAccountName
                            ? t("transactions.transferOption", {
                                account: row.after.transferAccountName,
                              })
                            : row.after.payeeName,
                        )}
                        <br />
                        <Text span inherit c="dimmed">
                          {change(label(row.before), label(row.after))}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
          {data.changed > data.transactions.length && (
            <Text size="xs" c="dimmed">
              {t("applyRules.more", { count: data.changed - data.transactions.length })}
            </Text>
          )}
        </Stack>
      )}
      <Text size="xs" c="dimmed">
        {t("applyRules.note")}
      </Text>
      {apply.isError && (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("applyRules.failed")}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="subtle" onClick={onClose}>
          {t(done ? "applyRules.close" : "applyRules.skip")}
        </Button>
        {!done && (
          <Button
            loading={apply.isPending}
            disabled={!data || data.changed === 0}
            onClick={() => apply.mutate({ ruleId, scope })}
          >
            {t("applyRules.apply")}
          </Button>
        )}
      </Group>
    </Stack>
  );
}
