/** Account list for the budget layout's navigation: on-budget and tracking, with balances. */
import { Badge, Box, Button, Group, NavLink, Skeleton, Stack, Text } from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../i18n/format.ts";
import { AccountDialog } from "./account-dialog.tsx";
import { accountsQuery, toReviewCountQuery } from "./queries.ts";

export function AccountsNav({
  budgetId,
  currency,
  canEdit,
}: {
  budgetId: string;
  currency: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { money } = useFormat();
  const { accountId } = useParams({ strict: false }) as { accountId?: string };
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [showClosed, setShowClosed] = useState(false);
  const [adding, setAdding] = useState(false);
  const accounts = useQuery(accountsQuery(budgetId, showClosed));
  const review = useQuery(toReviewCountQuery(budgetId));

  const section = (onBudget: boolean) =>
    accounts.data?.accounts.filter((a) => a.onBudget === onBudget) ?? [];
  const balance = (amount: number) => (
    <Text size="sm" c={amount < 0 ? "red" : "dimmed"}>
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
        {rows.map((account) => (
          <NavLink
            key={account.id}
            renderRoot={(props) => (
              <Link
                to="/budgets/$budgetId/accounts/$accountId"
                params={{ budgetId, accountId: account.id }}
                {...props}
              />
            )}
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
                {account.closedAt && (
                  <Badge size="xs" variant="light" color="gray">
                    {t("accounts.closed")}
                  </Badge>
                )}
              </Group>
            }
            rightSection={balance(account.balance)}
            style={{ borderRadius: "var(--mantine-radius-sm)" }}
          />
        ))}
      </Box>
    );
  };

  return (
    <Stack gap="sm" component="nav" aria-label={t("accounts.title")}>
      <NavLink
        renderRoot={(props) => (
          <Link to="/budgets/$budgetId/accounts" params={{ budgetId }} {...props} />
        )}
        active={!accountId && pathname.endsWith("/accounts")}
        label={t("accounts.all")}
        rightSection={
          review.data && review.data.count > 0 ? (
            <Badge color="yellow" variant="filled" size="sm" title={t("transactions.toReview")}>
              {review.data.count}
            </Badge>
          ) : undefined
        }
        style={{ borderRadius: "var(--mantine-radius-sm)" }}
      />
      {accounts.isPending ? (
        <Skeleton height={80} />
      ) : accounts.isError ? (
        <Text size="sm" c="red">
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
      <Group gap="xs" px="xs">
        {canEdit && (
          <Button
            size="xs"
            variant="light"
            leftSection={<IconPlus size={14} />}
            onClick={() => setAdding(true)}
          >
            {t("accounts.add")}
          </Button>
        )}
        <Button size="xs" variant="subtle" color="gray" onClick={() => setShowClosed((v) => !v)}>
          {showClosed ? t("accounts.hideClosed") : t("accounts.showClosed")}
        </Button>
      </Group>
      {adding && (
        <AccountDialog
          budgetId={budgetId}
          currency={currency}
          opened
          onClose={() => setAdding(false)}
        />
      )}
    </Stack>
  );
}
