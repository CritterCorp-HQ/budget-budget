/** The "Konten" entry of the budget navigation: all accounts on click, the single accounts unfolded. */
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import {
  Badge,
  Box,
  Button,
  Collapse,
  Group,
  NavLink,
  Skeleton,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconAlertTriangle, IconPlus, IconWallet } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { DragHandle, useDragAccessibility, useDragSensors, useSortableItem } from "../../dnd.tsx";
import { useFormat } from "../../i18n/format.ts";
import classes from "../../theme.module.css";
import { AccountDialog } from "./account-dialog.tsx";
import { type Account, accountsQuery, toReviewCountQuery, useReorderAccounts } from "./queries.ts";

export function AccountsNav({
  workspaceId,
  currency,
  canEdit,
  alwaysOpen = false,
}: {
  workspaceId: string;
  currency: string;
  canEdit: boolean;
  /** Phones: the drawer closes on every navigation, so the accounts are listed right away. */
  alwaysOpen?: boolean;
}) {
  const { t } = useTranslation();
  const { money } = useFormat();
  const { accountId } = useParams({ strict: false }) as { accountId?: string };
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [showClosed, setShowClosed] = useState(false);
  const [adding, setAdding] = useState(false);
  // Unfolds while an accounts page is shown and folds again once you leave: no state of its own.
  const onAccounts = pathname.includes("/accounts");
  const accounts = useQuery(accountsQuery(workspaceId, showClosed));
  const review = useQuery(toReviewCountQuery(workspaceId));
  const reorder = useReorderAccounts(workspaceId);

  const section = (onBudget: boolean) =>
    accounts.data?.accounts.filter((a) => a.onBudget === onBudget) ?? [];
  const balance = (amount: number) => (
    <Text size="sm" fw={amount < 0 ? 700 : 500} className={classes.numeric}>
      {money(amount, currency)}
    </Text>
  );

  const group = (label: string, onBudget: boolean, total: number | undefined) => {
    const rows = section(onBudget);
    if (rows.length === 0) return null;
    return (
      <Box>
        <Group justify="space-between" px="sm" mb={2}>
          <Text size="xs" fw={600} c="dimmed" tt="uppercase">
            {label}
          </Text>
          {total !== undefined && balance(total)}
        </Group>
        <SortableAccounts
          rows={rows}
          canReorder={canEdit && rows.length > 1}
          onReorder={reorder}
          renderRow={(account) => (
            <NavLink
              renderRoot={(props) => (
                <Link
                  to="/workspaces/$workspaceId/accounts/$accountId"
                  params={{ workspaceId, accountId: account.id }}
                  {...props}
                />
              )}
              px={6}
              py={7}
              active={accountId === account.id}
              label={
                <Group gap={6} wrap="nowrap">
                  <Text
                    size="sm"
                    truncate
                    style={{ flex: 1 }}
                    {...(account.closedAt && { c: "dimmed" })}
                  >
                    {account.name}
                  </Text>
                  {account.bank && account.bank.difference !== 0 && (
                    <Tooltip label={t("approval.differenceTooltip")}>
                      <Text span bg="warning.6" lh={1}>
                        <IconAlertTriangle size={14} aria-label={t("approval.differenceTooltip")} />
                      </Text>
                    </Tooltip>
                  )}
                  {account.closedAt && (
                    <Badge size="xs" variant="compact" color="gray">
                      {t("accounts.closed")}
                    </Badge>
                  )}
                </Group>
              }
              rightSection={balance(account.balance)}
              style={{ borderRadius: "var(--mantine-radius-sm)", flex: 1, minWidth: 0 }}
            />
          )}
        />
      </Box>
    );
  };

  return (
    <Box>
      <Group gap={2} wrap="nowrap">
        <NavLink
          renderRoot={(props) => (
            <Link
              to="/workspaces/$workspaceId/accounts"
              params={{ workspaceId }}
              activeOptions={{ exact: true }}
              {...props}
            />
          )}
          active={!accountId && pathname.endsWith("/accounts")}
          label={t("accounts.title")}
          leftSection={<IconWallet size={18} stroke={1.5} />}
          rightSection={
            review.data && review.data.count > 0 ? (
              <Badge color="warning" variant="filled" size="sm" title={t("transactions.toReview")}>
                {review.data.count}
              </Badge>
            ) : undefined
          }
          style={{ borderRadius: "var(--mantine-radius-sm)", flex: 1, minWidth: 0 }}
        />
      </Group>
      <Collapse expanded={alwaysOpen || onAccounts}>
        <Stack
          gap="sm"
          ml={2}
          mt={4}
          pl={2}
          style={{ borderLeft: "1px solid var(--mantine-color-default-border)" }}
        >
          {accounts.isPending ? (
            <Skeleton height={80} />
          ) : accounts.isError ? (
            <Text size="sm">
              <IconAlertTriangle size={14} color="var(--mantine-color-danger-6)" />{" "}
              {t("accounts.loadFailed")}
            </Text>
          ) : accounts.data.accounts.length === 0 ? (
            <Text size="sm" c="dimmed" px="sm">
              {t("accounts.empty")}
            </Text>
          ) : (
            <>
              {group(t("accounts.onBudget"), true, accounts.data.totals.onBudget)}
              {group(t("accounts.tracking"), false, accounts.data.totals.tracking)}
            </>
          )}
          <Group gap="xs">
            {canEdit && (
              <Button
                size="xs"
                variant="subtle"
                leftSection={<IconPlus size={14} />}
                onClick={() => setAdding(true)}
              >
                {t("accounts.add")}
              </Button>
            )}
            <Button size="xs" variant="subtle" onClick={() => setShowClosed((v) => !v)}>
              {showClosed ? t("accounts.hideClosed") : t("accounts.showClosed")}
            </Button>
          </Group>
        </Stack>
      </Collapse>
      {adding && (
        <AccountDialog
          workspaceId={workspaceId}
          currency={currency}
          opened
          onClose={() => setAdding(false)}
        />
      )}
    </Box>
  );
}

/** One section of the navigation; its accounts can be dragged into a new order. */
function SortableAccounts({
  rows,
  canReorder,
  onReorder,
  renderRow,
}: {
  rows: Account[];
  canReorder: boolean;
  onReorder: (ids: string[]) => void;
  renderRow: (account: Account) => ReactNode;
}) {
  const sensors = useDragSensors();
  const ids = rows.map((a) => a.id);
  const accessibility = useDragAccessibility((id) => {
    const index = ids.indexOf(String(id));
    const account = rows[index];
    return account ? { name: account.name, position: index + 1, count: rows.length } : null;
  });
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = [...ids];
    next.splice(to, 0, ...next.splice(from, 1));
    onReorder(next);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={accessibility}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {rows.map((account) => (
          <SortableAccount key={account.id} account={account} canReorder={canReorder}>
            {renderRow(account)}
          </SortableAccount>
        ))}
      </SortableContext>
    </DndContext>
  );
}

function SortableAccount({
  account,
  canReorder,
  children,
}: {
  account: Account;
  canReorder: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const sortable = useSortableItem(account.id, "account", !canReorder);
  return (
    <Group gap={2} wrap="nowrap" ref={sortable.ref} style={sortable.style}>
      {canReorder && (
        <DragHandle handle={sortable.handle} label={t("dnd.handle", { name: account.name })} />
      )}
      {children}
    </Group>
  );
}
