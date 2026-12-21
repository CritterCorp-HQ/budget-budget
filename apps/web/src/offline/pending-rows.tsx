/**
 * Entries waiting in the offline queue, shown in the register as "Ausstehend" rows (ADR 0030):
 * they can be edited or discarded until the server has taken them over. A rejected entry stays
 * here as "Fehlgeschlagen" with the reason, until it is fixed or discarded.
 */
import { categoryLabel } from "@budget-budget/core";
import { ActionIcon, Badge, Group, Paper, Table, Text, Tooltip } from "@mantine/core";
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconClock,
  IconPencil,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { accountsQuery, entryCategoriesQuery, payeesQuery } from "../routes/accounts/queries.ts";
import { TransactionForm } from "../routes/accounts/transaction-form.tsx";
import theme from "../theme.module.css";
import { entryToRow, inputFromEdit } from "./pending-row.ts";
import { editEntry, type QueuedEntry, removeEntry } from "./queue.ts";
import { triggerSync, useSyncStatus } from "./sync.ts";

interface Props {
  workspaceId: string;
  entries: QueuedEntry[];
  /** The register's table layout (wide) or its card list. */
  wide: boolean;
  /** The all-accounts view has an account column. */
  showAccount: boolean;
  currency: string;
  canEdit: boolean;
}

export function PendingRows({ workspaceId, entries, wide, showAccount, currency, canEdit }: Props) {
  const { t } = useTranslation();
  const { money, calendarDate } = useFormat();
  const sync = useSyncStatus();
  const [editingId, setEditingId] = useState<string | null>(null);
  const accounts = useQuery(accountsQuery(workspaceId, true));
  const categories = useQuery(entryCategoriesQuery(workspaceId));
  const payees = useQuery(payeesQuery(workspaceId));
  const accountList = accounts.data?.accounts ?? [];
  const selectable = accountList.filter((a) => !a.closedAt);

  const categoryNames = useMemo(() => {
    const names = new Map<string, string>();
    if (categories.data) {
      names.set(categories.data.income.id, t("transactions.readyToAssign"));
      for (const group of categories.data.groups) {
        for (const c of group.categories) names.set(c.id, categoryLabel(c));
      }
    }
    return names;
  }, [categories.data, t]);

  const describeError = (entry: QueuedEntry) => {
    const error = entry.error;
    if (!error) return null;
    if (error.status === 403) return t("offline.errors.forbidden");
    if (error.status === 404) return t("offline.errors.not_found");
    switch (error.code) {
      case "invalid_reference":
        switch (error.field) {
          case "accountId":
            return t("offline.errors.invalid_reference.accountId");
          case "transferAccountId":
            return t("offline.errors.invalid_reference.transferAccountId");
          case "categoryId":
            return t("offline.errors.invalid_reference.categoryId");
          case "payeeId":
            return t("offline.errors.invalid_reference.payeeId");
          default:
            return t("offline.errors.invalid_reference.default");
        }
      case "account_closed":
        return t("offline.errors.account_closed");
      case "category_not_allowed":
        return t("offline.errors.category_not_allowed");
      case "split_not_allowed":
        return t("offline.errors.split_not_allowed");
      case "splits_mismatch":
        return t("offline.errors.splits_mismatch");
      case "same_account":
        return t("offline.errors.same_account");
      case "debt_category_conflict":
        return t("offline.errors.debt_category_conflict");
      case "id_conflict":
        return t("offline.errors.id_conflict");
      default:
        return t("offline.errors.generic", { code: error.code });
    }
  };

  const renderEntry = (entry: QueuedEntry) => {
    const { input } = entry;
    const row = entryToRow(entry, accountList);
    const sending = sync.inFlight.includes(entry.id);
    const failed = entry.status === "failed";

    if (editingId === entry.id) {
      const form = (
        <TransactionForm
          mode="edit"
          autoFocus
          currency={currency}
          accounts={selectable}
          transferAccounts={accountList}
          categories={categories.data}
          payees={payees.data?.payees ?? []}
          defaultAccountId={undefined}
          showAccount
          initial={row}
          onSubmit={(edited) => {
            setEditingId(null);
            void editEntry(entry.id, inputFromEdit(entry, edited)).then(() => triggerSync());
          }}
          onCancel={() => setEditingId(null)}
          onDelete={() => {
            setEditingId(null);
            void removeEntry(entry.id);
          }}
        />
      );
      return wide ? (
        <Table.Tr key={entry.id}>
          <Table.Td colSpan={showAccount ? 8 : 7}>
            <Paper withBorder p="sm" radius="sm">
              {form}
            </Paper>
          </Table.Td>
        </Table.Tr>
      ) : (
        <Paper key={entry.id} withBorder p="sm" radius="sm">
          {form}
        </Paper>
      );
    }

    const payee = input.transferAccountId ? (
      <>
        <IconArrowsExchange
          size={14}
          aria-hidden
          style={{ verticalAlign: "middle", marginRight: 4 }}
        />
        {t(input.amount < 0 ? "transactions.transferOut" : "transactions.transferIn", {
          account: row.transferAccountName ?? "",
        })}
      </>
    ) : (
      input.payeeName
    );
    const category = input.splits?.length
      ? t("splits.label", { count: input.splits.length })
      : input.categoryId
        ? (categoryNames.get(input.categoryId) ?? t("offline.pending.unknownCategory"))
        : null;
    const outflow = input.amount < 0 ? money(-input.amount, currency) : "";
    const inflow = input.amount >= 0 ? money(input.amount, currency) : "";
    const reason = describeError(entry);
    const badge = (
      <Badge
        size="xs"
        variant="compact"
        leftSection={failed ? <IconAlertTriangle size={12} /> : <IconClock size={12} />}
        color={failed ? "danger" : "gray"}
        // Never shrink or truncate the label; the payee text gives way instead.
        style={{ flexShrink: 0, overflow: "visible", textOverflow: "clip" }}
      >
        {failed
          ? t("offline.pending.failed")
          : sending
            ? t("offline.pending.sending")
            : t("offline.pending.badge")}
      </Badge>
    );
    const buttons = canEdit && (
      <Group gap={2} wrap="nowrap">
        <Tooltip label={t("offline.pending.edit")}>
          <ActionIcon
            variant="subtle"
            disabled={sending}
            aria-label={t("offline.pending.edit")}
            onClick={() => setEditingId(entry.id)}
          >
            <IconPencil size={16} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t("offline.pending.discard")}>
          <ActionIcon
            variant="subtle"
            color="danger"
            disabled={sending}
            aria-label={t("offline.pending.discard")}
            onClick={() => void removeEntry(entry.id)}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
    );
    const errorLine = reason && (
      <Text size="xs" role="alert">
        <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" /> {reason}
      </Text>
    );

    if (wide) {
      return (
        <Table.Tr key={entry.id} data-pending-entry={entry.id}>
          <Table.Td>{calendarDate(input.date)}</Table.Td>
          {showAccount && <Table.Td>{row.accountName}</Table.Td>}
          <Table.Td>
            <Group gap={6} wrap="nowrap">
              {badge}
              <Text span truncate inherit>
                {payee}
              </Text>
            </Group>
            {errorLine}
          </Table.Td>
          <Table.Td>{category}</Table.Td>
          <Table.Td c="dimmed">
            <Text truncate inherit title={input.memo}>
              {input.memo}
            </Text>
          </Table.Td>
          <Table.Td className={theme.numeric}>{outflow}</Table.Td>
          <Table.Td className={theme.numeric}>{inflow}</Table.Td>
          <Table.Td>{buttons}</Table.Td>
        </Table.Tr>
      );
    }
    return (
      <Paper key={entry.id} withBorder p="sm" radius="sm" data-pending-entry={entry.id}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <div style={{ minWidth: 0 }}>
            <Group gap={6} wrap="nowrap">
              {badge}
              <Text fw={500} truncate>
                {payee || input.memo || "–"}
              </Text>
            </Group>
            <Text size="xs" c="dimmed">
              {calendarDate(input.date)}
              {showAccount && ` · ${row.accountName}`}
            </Text>
            {category && <Text size="sm">{category}</Text>}
            {payee && input.memo && (
              <Text size="xs" c="dimmed" truncate>
                {input.memo}
              </Text>
            )}
            {errorLine}
          </div>
          <Group gap={4} wrap="nowrap">
            <Text fw={input.amount < 0 ? 700 : 500} className={theme.numeric}>
              {outflow ? `−${outflow}` : inflow}
            </Text>
            {buttons}
          </Group>
        </Group>
      </Paper>
    );
  };

  return <>{entries.map(renderEntry)}</>;
}
