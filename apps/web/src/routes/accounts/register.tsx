/** The account register (`/accounts/$accountId`) and the all-accounts view (`/accounts`). */

import { categoryLabel, needsReview as needsReviewRow } from "@budget-budget/core";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Menu,
  Modal,
  Paper,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { useDebouncedValue, useMediaQuery } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconBuildingBank,
  IconCheck,
  IconCircleCheck,
  IconCircleDashed,
  IconClockHour4,
  IconDotsVertical,
  IconLock,
  IconPercentage,
  IconPlus,
  IconRepeat,
  IconSearch,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Fragment, type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { currentMonth, monthQuery } from "../../budget-screen/data.ts";
import { useCurrency } from "../../budget-settings.ts";
import { useFormat } from "../../i18n/format.ts";
import { useEnterTransaction, usePendingEntries } from "../../offline/hooks.ts";
import { useOnline } from "../../offline/network.ts";
import { PendingRows } from "../../offline/pending-rows.tsx";
import { OfflineNotice } from "../../offline/status.tsx";
import theme from "../../theme.module.css";
import { useSyncNow } from "../bank/import-history.tsx";
import { useBankConnections } from "../bank/queries.ts";
import { RuleFromTransaction } from "../rules/from-transaction.tsx";
import { useScheduleControls } from "../scheduled/controls.tsx";
import { useScheduledMutations } from "../scheduled/queries.ts";
import { ScheduledLine, useUpcoming } from "../scheduled/upcoming.tsx";
import { parseTagsParam, tagsParam } from "../tags/filter.ts";
import { RowTags, TagFilter } from "../tags/tag-ui.tsx";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { AccountDialog } from "./account-dialog.tsx";
import styles from "./accounts.module.css";
import { BankDetails } from "./bank-details.tsx";
import { InvestmentSections } from "./investment/investment-screen.tsx";
import { LoanSections } from "./loan/loan-screen.tsx";
import {
  type Account,
  ApiError,
  accountsQuery,
  entryCategoriesQuery,
  payeesQuery,
  type TransactionInput,
  type TransactionRow,
  tagsQuery,
  toReviewCountQuery,
  transactionsQuery,
  useAccountMutations,
  useApproveTransactions,
  useDeleteTransaction,
  useUpdateTransaction,
} from "./queries.ts";
import { ReconcileDialog, UnlockReconciled } from "./reconcile.tsx";
import { SplitLineList, SplitLineRows, SplitToggle } from "./split-lines.tsx";
import { TransactionForm, todayIso } from "./transaction-form.tsx";

export function RegisterPage() {
  const { t } = useTranslation();
  const { money, calendarDate, dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const { accountId } = useParams({ strict: false }) as { accountId?: string };
  const canEdit = budget?.role !== "viewer";
  const currency = useCurrency();
  const wide = useMediaQuery("(min-width: 62em)");

  const [search, setSearch] = useState("");
  const [debouncedSearch] = useDebouncedValue(search.trim(), 250);
  const searchParams = useSearch({ strict: false }) as { review?: boolean; tags?: string };
  const [review, setReview] = useState(Boolean(searchParams.review));
  const reviewRequested = Boolean(searchParams.review);
  // The tag filter lives in the URL (`?tags=<id>,<id>`), so it survives reloads and links.
  const navigate = useNavigate();
  const tagFilterKey = parseTagsParam(searchParams.tags).join(",");
  const setTagFilter = (ids: string[]) =>
    navigate({
      to: ".",
      search: (previous) => {
        const { tags: _replaced, ...rest } = previous;
        const tags = tagsParam(ids);
        return { ...rest, ...(tags && { tags }) };
      },
      replace: true,
    });
  useEffect(() => {
    if (reviewRequested) setReview(true);
  }, [reviewRequested]);
  const [reconciling, setReconciling] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A reconciled transaction asks before it changes (the server answers 409 `reconciled`).
  const [unlock, setUnlock] = useState<
    | { kind: "edit"; id: string; patch: Parameters<typeof update.mutate>[0]["patch"] }
    | { kind: "delete"; id: string }
  >();
  const [hideReconciled, setHideReconciled] = useStoredFlag(HIDE_KEY, false);
  const [showScheduled, setShowScheduled] = useStoredFlag(SHOW_SCHEDULED_KEY, true);
  const [entering, setEntering] = useState(false);
  const [restore, setRestore] = useState<{ nonce: number; input: TransactionInput }>();

  // Closed accounts are only listed on request, but we still need the one we're looking at.
  const accounts = useQuery(accountsQuery(workspaceId, true));
  const categories = useQuery(entryCategoriesQuery(workspaceId));
  const payees = useQuery(payeesQuery(workspaceId));
  const toReview = useQuery(toReviewCountQuery(workspaceId, accountId));
  const tagList = useQuery(tagsQuery(workspaceId));
  const account = accounts.data?.accounts.find((a) => a.id === accountId);

  // A link to a tag that was deleted since is ignored once the tags are known.
  const tagFilter = useMemo(() => {
    const ids = parseTagsParam(tagFilterKey);
    const known = tagList.data?.tags;
    return known ? ids.filter((id) => known.some((tag) => tag.id === id)) : ids;
  }, [tagFilterKey, tagList.data]);
  const filters = {
    accountId,
    review: review || undefined,
    q: debouncedSearch || undefined,
    tags: tagFilter.length > 0 ? tagFilter : undefined,
  };
  const list = useInfiniteQuery(transactionsQuery(workspaceId, filters));
  const allRows = useMemo(() => list.data?.pages.flatMap((p) => p.transactions) ?? [], [list.data]);
  const rows = useMemo(
    () => (hideReconciled ? allRows.filter((r) => r.cleared !== "reconciled") : allRows),
    [allRows, hideReconciled],
  );

  // New entries also work without a connection: they wait in a queue (ADR 0030).
  const create = useEnterTransaction(workspaceId);
  const queuedEntries = usePendingEntries(workspaceId, accountId);
  const online = useOnline();
  const schedule = useScheduledMutations(workspaceId);
  const scheduleControls = useScheduleControls(workspaceId, currency, accountId);
  const upcoming = useUpcoming(workspaceId, accountId);
  const update = useUpdateTransaction(workspaceId);
  const remove = useDeleteTransaction(workspaceId);
  const approve = useApproveTransactions(workspaceId);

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
  const accountById = useMemo(
    () => new Map((accounts.data?.accounts ?? []).map((a) => [a.id, a])),
    [accounts.data],
  );
  const selectable = (accounts.data?.accounts ?? []).filter((a) => !a.closedAt);

  const fail = (message: string) => setProblem(message);
  const submitNew = (input: TransactionInput) => {
    setProblem(null);
    setEntering(false);
    const onError = () => {
      fail(t("transactions.saveFailed"));
      setRestore({ nonce: Date.now(), input });
      setEntering(true);
    };
    // A repetition, or a date in the future, makes a schedule (ADR 0013); the server enters the
    // first occurrence right away when it is already due.
    if (input.repeat || input.date > todayIso()) {
      if (!online) {
        // Schedules are not part of the offline queue.
        fail(t("offline.needsConnection"));
        setRestore({ nonce: Date.now(), input });
        setEntering(true);
        return;
      }
      schedule.create.mutate(
        {
          accountId: input.accountId,
          date: input.date,
          frequency: input.repeat ?? { unit: "once", interval: 1 },
          amount: input.amount,
          categoryId: input.categoryId,
          memo: input.memo,
          ...(input.transferAccountId
            ? { transferAccountId: input.transferAccountId }
            : input.payeeName && { payeeName: input.payeeName }),
        },
        { onError },
      );
      return;
    }
    create.mutate(input, { onError });
  };
  const submitEdit = (row: TransactionRow, input: TransactionInput) => {
    setProblem(null);
    setEditingId(null);
    saveEdit(row.id, input);
  };
  const saveEdit = (id: string, patch: Parameters<typeof update.mutate>[0]["patch"]) =>
    update.mutate(
      { id, patch },
      {
        onError: (error) =>
          error instanceof ApiError && error.code === "reconciled"
            ? setUnlock({ kind: "edit", id, patch })
            : fail(t("transactions.saveFailed")),
      },
    );
  const toggleCleared = (row: TransactionRow) =>
    saveEdit(row.id, { cleared: row.cleared === "uncleared" });
  const approveRows = (ids: string[]) =>
    approve.mutate(ids, { onError: () => fail(t("approval.failed")) });
  const unapproved = rows.filter((row) => !row.approved && !row.id.startsWith("pending-"));
  const deleteRow = (row: TransactionRow) => {
    setProblem(null);
    setEditingId(null);
    removeRow(row.id);
  };
  const removeRow = (id: string, unlockReconciled?: boolean) =>
    remove.mutate(
      { id, ...(unlockReconciled && { unlockReconciled }) },
      {
        onError: (error) =>
          error instanceof ApiError && error.code === "reconciled"
            ? setUnlock({ kind: "delete", id })
            : fail(t("transactions.deleteFailed")),
      },
    );

  if (accountId && accounts.isSuccess && !account) {
    return (
      <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
        {t("accounts.notFound")}
      </Alert>
    );
  }
  if (!budget) return null;

  const isLoan = account?.type === "loan";
  const isInvestment = account?.type === "investment" || account?.type === "savings";
  const formAccounts = account && !account.closedAt ? [account] : selectable;
  const entryDisabled = (account?.closedAt ?? null) !== null || selectable.length === 0;

  // Scheduled transactions are the top lines of the unfiltered list.
  const unfiltered = !search && !review && tagFilter.length === 0;
  const scheduledShown = unfiltered && upcoming.any;
  // Entries waiting in the offline queue (ADR 0030) are listed unfiltered only: a filter can't tell.
  const queued = unfiltered ? queuedEntries : [];
  const scheduledRows = scheduledShown && showScheduled ? upcoming.soon : [];
  const renderScheduled = (wideLine: boolean) =>
    scheduledRows.map((schedule) => (
      <ScheduledLine
        key={`schedule-${schedule.id}`}
        schedule={schedule}
        wide={wideLine}
        showAccount={!accountId}
        accountId={accountId}
        currency={currency}
        canEdit={canEdit}
        controls={scheduleControls}
      />
    ));

  const pendingRows = (wideLine: boolean) =>
    queued.length > 0 ? (
      <PendingRows
        workspaceId={workspaceId}
        entries={queued}
        wide={wideLine}
        showAccount={!accountId}
        currency={currency}
        canEdit={canEdit}
      />
    ) : null;

  const renderRow = (row: TransactionRow) => {
    const rowAccount = accountById.get(row.accountId);
    const needsReview = needsReviewRow({
      onBudget: rowAccount?.onBudget ?? true,
      approved: row.approved,
      categoryId: row.categoryId,
      splits: row.splits,
      transfer: row.isTransfer
        ? { otherOnBudget: accountById.get(row.transferAccountId ?? "")?.onBudget ?? true }
        : null,
    });
    if (editingId === row.id) {
      return (
        <Paper key={row.id} withBorder p="sm" radius="sm">
          <TransactionForm
            mode="edit"
            autoFocus
            currency={currency}
            accounts={rowAccount ? uniqueAccounts(selectable, rowAccount) : selectable}
            transferAccounts={accounts.data?.accounts ?? []}
            categories={categories.data}
            payees={payees.data?.payees ?? []}
            defaultAccountId={undefined}
            showAccount
            initial={row}
            onSubmit={(input) => submitEdit(row, input)}
            onCancel={() => setEditingId(null)}
            onDelete={() => deleteRow(row)}
          />
        </Paper>
      );
    }
    return (
      <TransactionLine
        key={row.id}
        row={row}
        wide={Boolean(wide)}
        showAccount={!accountId}
        needsReview={needsReview}
        uncategorized={row.categoryId === null}
        categoryName={row.categoryId ? categoryNames.get(row.categoryId) : undefined}
        categoryNames={categoryNames}
        canEdit={canEdit}
        onFilterTag={(tagId) => setTagFilter([tagId])}
        dateLabel={calendarDate(row.date)}
        outflow={row.amount < 0 ? money(-row.amount, currency) : ""}
        inflow={row.amount >= 0 ? money(row.amount, currency) : ""}
        onEdit={() => setEditingId(row.id)}
        onToggleCleared={() => toggleCleared(row)}
        onApprove={() => approveRows([row.id])}
      />
    );
  };

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={3}>{account?.name ?? t("accounts.all")}</Title>
          {account && (
            <Group gap="md">
              <Text size="sm">
                {t("accounts.balance")}: <b>{money(account.balance, currency)}</b>
              </Text>
              <Text size="sm" fw={account.clearedBalance < 0 ? 700 : 400}>
                {t("accounts.clearedBalance")}: {money(account.clearedBalance, currency)}
              </Text>
              {account.paymentCategoryId && (
                <PaymentReady
                  workspaceId={workspaceId}
                  categoryId={account.paymentCategoryId}
                  currency={currency}
                />
              )}
              {account.closedAt && (
                <Badge variant="compact" color="gray">
                  {t("accounts.closed")}
                </Badge>
              )}
            </Group>
          )}
          {account && (
            <Text size="xs" c="dimmed">
              {account.lastReconciledAt
                ? t("reconcile.lastReconciled", { date: dateTime(account.lastReconciledAt) })
                : t("reconcile.never")}
            </Text>
          )}
        </div>
        {canEdit && (
          <Group gap="xs">
            {!entryDisabled && (
              <Button
                leftSection={<IconPlus size={16} />}
                // Loans are not meant to be booked by hand: the entry form stays out of the way.
                {...(isLoan && { variant: "subtle" })}
                onClick={() => setEntering(true)}
              >
                {t("transactions.newEntry")}
              </Button>
            )}
            {account && !account.closedAt && (
              <Button variant="subtle" size="xs" onClick={() => setReconciling(true)}>
                {t("reconcile.action")}
              </Button>
            )}
            {account && (
              <AccountMenu workspaceId={workspaceId} account={account} currency={currency} />
            )}
          </Group>
        )}
      </Group>

      {account?.bank && account.bank.difference !== 0 && (
        <BankDifference
          workspaceId={workspaceId}
          account={account}
          bank={account.bank}
          currency={currency}
          canEdit={canEdit}
        />
      )}

      {account && isLoan && (
        <LoanSections
          workspaceId={workspaceId}
          account={account}
          currency={currency}
          canEdit={canEdit}
        />
      )}
      {account && isInvestment && (
        <InvestmentSections
          workspaceId={workspaceId}
          account={account}
          currency={currency}
          canEdit={canEdit}
        />
      )}

      {canEdit && !entryDisabled && (
        <Modal
          opened={entering}
          onClose={() => setEntering(false)}
          title={t("transactions.newEntry")}
          size="xl"
          centered
        >
          <TransactionForm
            mode="new"
            autoFocus
            currency={currency}
            accounts={formAccounts}
            transferAccounts={accounts.data?.accounts ?? []}
            categories={categories.data}
            payees={payees.data?.payees ?? []}
            defaultAccountId={accountId ?? selectable[0]?.id}
            showAccount={!accountId}
            restore={restore}
            onSubmit={submitNew}
          />
        </Modal>
      )}

      {problem && (
        <Alert
          color="danger"
          icon={<IconAlertTriangle size={16} />}
          withCloseButton
          onClose={() => setProblem(null)}
        >
          {problem}
        </Alert>
      )}

      <Group gap="xs" align="center" className={styles.filters}>
        <TextInput
          variant="quiet"
          style={{ flex: "1 1 220px" }}
          leftSection={<IconSearch size={16} />}
          placeholder={t("transactions.search")}
          aria-label={t("transactions.search")}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
        <TagFilter
          variant="quiet"
          style={{ flex: "1 1 200px", maxWidth: 360 }}
          value={tagFilter}
          onChange={setTagFilter}
        />
        {canEdit && review && unapproved.length > 0 && (
          <Button
            variant="subtle"
            leftSection={<IconCheck size={16} />}
            loading={approve.isPending}
            onClick={() => approveRows(unapproved.map((row) => row.id))}
          >
            {t("approval.approveAll")} ({unapproved.length})
          </Button>
        )}
        {scheduledShown && (
          <Switch
            label={t("scheduled.show")}
            checked={showScheduled}
            onChange={(e) => setShowScheduled(e.currentTarget.checked)}
          />
        )}
        <Switch
          label={t("reconcile.hide")}
          checked={hideReconciled}
          onChange={(e) => setHideReconciled(e.currentTarget.checked)}
        />
        <Switch
          label={
            <Group gap={6}>
              {t("transactions.review")}
              {toReview.data && toReview.data.count > 0 && (
                <Badge
                  size="sm"
                  variant="compact"
                  color="warning"
                  leftSection={<IconAlertTriangle size={12} />}
                >
                  {toReview.data.count}
                </Badge>
              )}
            </Group>
          }
          checked={review}
          onChange={(e) => setReview(e.currentTarget.checked)}
        />
      </Group>

      {!online && <OfflineNotice kind="offline" />}
      {list.isError && online && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {t("transactions.loadFailed")}
        </Alert>
      )}
      {list.isSuccess && rows.length === 0 && scheduledRows.length === 0 && queued.length === 0 && (
        <Text c="dimmed" ta="center" py="xl">
          {search || review || tagFilter.length > 0
            ? t("transactions.emptyFiltered")
            : t("transactions.empty")}
        </Text>
      )}
      {(rows.length > 0 || scheduledRows.length > 0 || queued.length > 0) &&
        (wide ? (
          // Fixed layout: date, amounts and buttons keep their width, the text columns share the
          // rest. Contain overflow at narrow desktop widths.
          <div className={styles.register}>
            <Table verticalSpacing={3} highlightOnHover layout="fixed" w="100%">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={92}>{t("transactions.date")}</Table.Th>
                  {!accountId && <Table.Th w="9%">{t("transactions.account")}</Table.Th>}
                  <Table.Th w="21%">{t("transactions.payee")}</Table.Th>
                  <Table.Th w="16%">{t("transactions.category")}</Table.Th>
                  <Table.Th>{t("transactions.memo")}</Table.Th>
                  <Table.Th w={96} className={theme.numeric}>
                    {t("transactions.outflow")}
                  </Table.Th>
                  <Table.Th w={96} className={theme.numeric}>
                    {t("transactions.inflow")}
                  </Table.Th>
                  <Table.Th w={124} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {renderScheduled(true)}
                {pendingRows(true)}
                {rows.map((row) =>
                  editingId === row.id ? (
                    <Table.Tr key={row.id}>
                      <Table.Td colSpan={accountId ? 7 : 8}>{renderRow(row)}</Table.Td>
                    </Table.Tr>
                  ) : (
                    renderRow(row)
                  ),
                )}
              </Table.Tbody>
            </Table>
          </div>
        ) : (
          <div className={styles.list}>
            {renderScheduled(false)}
            {pendingRows(false)}
            {rows.map(renderRow)}
          </div>
        ))}
      {scheduleControls.dialogs}
      {reconciling && account && (
        <ReconcileDialog
          workspaceId={workspaceId}
          account={account}
          currency={currency}
          onClose={() => setReconciling(false)}
        />
      )}
      {unlock && (
        <UnlockReconciled
          kind={unlock.kind}
          onCancel={() => setUnlock(undefined)}
          onConfirm={() => {
            const pending = unlock;
            setUnlock(undefined);
            if (pending.kind === "edit") {
              saveEdit(pending.id, { ...pending.patch, unlockReconciled: true });
            } else {
              removeRow(pending.id, true);
            }
          }}
        />
      )}
      {list.hasNextPage && (
        <Group justify="center">
          <Button
            variant="subtle"
            loading={list.isFetchingNextPage}
            onClick={() => list.fetchNextPage()}
          >
            {t("transactions.loadMore")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

function uniqueAccounts(list: Account[], current: Account) {
  return list.some((a) => a.id === current.id) ? list : [...list, current];
}

/** One transaction as a table row (wide screens) or a compact card (phones). */
function TransactionLine({
  row,
  wide,
  showAccount,
  needsReview,
  uncategorized,
  categoryName,
  categoryNames,
  canEdit,
  onFilterTag,
  dateLabel,
  outflow,
  inflow,
  onEdit,
  onToggleCleared,
  onApprove,
}: {
  row: TransactionRow;
  wide: boolean;
  showAccount: boolean;
  needsReview: boolean;
  uncategorized: boolean;
  categoryName: string | undefined;
  categoryNames: Map<string, string>;
  canEdit: boolean;
  /** A click on a tag badge filters the list by that tag. */
  onFilterTag: (tagId: string) => void;
  dateLabel: string;
  outflow: string;
  inflow: string;
  onEdit: () => void;
  onToggleCleared: () => void;
  onApprove: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const [expanded, setExpanded] = useState(false);
  const isSplit = row.splits.length > 0;
  const pending = row.id.startsWith("pending-");
  const cleared = row.cleared !== "uncleared";
  const highlight = needsReview ? styles.review : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (isSplit && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      setExpanded(event.key === "ArrowRight");
    } else if (event.key === "Enter" && canEdit && !pending) {
      event.preventDefault();
      onEdit();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const sibling =
        event.key === "ArrowDown"
          ? event.currentTarget.nextElementSibling
          : event.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) sibling.focus();
    }
  };

  const clearedButton =
    row.cleared === "reconciled" ? (
      <Tooltip label={t("reconcile.locked")}>
        <ActionIcon variant="subtle" disabled aria-label={t("reconcile.locked")} data-reconciled>
          <IconLock size={18} />
        </ActionIcon>
      </Tooltip>
    ) : (
      <Tooltip label={cleared ? t("transactions.markUncleared") : t("transactions.markCleared")}>
        <ActionIcon
          variant="subtle"
          disabled={!canEdit || pending}
          aria-pressed={cleared}
          aria-label={t("transactions.cleared")}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCleared();
          }}
        >
          {cleared ? <IconCircleCheck size={18} /> : <IconCircleDashed size={18} />}
        </ActionIcon>
      </Tooltip>
    );
  const approveButton = !row.approved ? (
    <Tooltip label={t("approval.approve")}>
      <ActionIcon
        variant="subtle"
        disabled={!canEdit || pending}
        aria-label={t("approval.approve")}
        onClick={(e) => {
          e.stopPropagation();
          onApprove();
        }}
      >
        <IconCheck size={16} />
      </ActionIcon>
    </Tooltip>
  ) : null;
  // A small "new" badge for unapproved rows and a quiet bank icon for imported ones.
  const markers = (
    <>
      {!row.approved && (
        <Badge
          size="xs"
          variant="compact"
          color="warning"
          mr={6}
          // Never shrink or truncate the label; the payee text gives way instead.
          style={{ flexShrink: 0, overflow: "visible", textOverflow: "clip" }}
        >
          {t("approval.new")}
        </Badge>
      )}
      {row.pending && (
        <Tooltip label={t("transactions.pendingHint")}>
          <Text span c="dimmed" mr={6} style={{ lineHeight: 1 }}>
            <IconClockHour4 size={14} aria-label={t("transactions.pending")} />
          </Text>
        </Tooltip>
      )}
      {row.fromSchedule && (
        <Tooltip label={t("transactions.fromSchedule")}>
          <Text span c="dimmed" mr={6} style={{ lineHeight: 1 }}>
            <IconRepeat size={14} aria-label={t("transactions.fromSchedule")} />
          </Text>
        </Tooltip>
      )}
      {row.interest && (
        <Tooltip label={t("loan.interestBooking")}>
          <Text span c="dimmed" mr={6} style={{ lineHeight: 1 }}>
            <IconPercentage size={14} aria-label={t("loan.interestBooking")} />
          </Text>
        </Tooltip>
      )}
      {row.returnBooking && (
        <Tooltip label={t("investment.returnBooking")}>
          <Text span c="dimmed" mr={6} style={{ lineHeight: 1 }}>
            <IconPercentage size={14} aria-label={t("investment.returnBooking")} />
          </Text>
        </Tooltip>
      )}
    </>
  );
  const tools = (
    <>
      {row.imported && <BankDetails workspaceId={workspaceId} transactionId={row.id} />}
      {canEdit && !pending && !row.isTransfer && (
        <RuleFromTransaction workspaceId={workspaceId} row={row} />
      )}
    </>
  );
  // A transfer shows its direction and the other account instead of a payee.
  const payeeText = row.isTransfer ? (
    <>
      <IconArrowsExchange
        size={14}
        aria-hidden
        style={{ verticalAlign: "middle", marginRight: 4 }}
      />
      {t(row.amount < 0 ? "transactions.transferOut" : "transactions.transferIn", {
        account: row.transferAccountName ?? "",
      })}
    </>
  ) : (
    row.payeeName
  );
  const tags = (
    <RowTags
      transactionId={row.id}
      tags={row.tags}
      canEdit={canEdit}
      pending={pending}
      onFilter={onFilterTag}
    />
  );
  const category = isSplit ? (
    <SplitToggle
      count={row.splits.length}
      expanded={expanded}
      onToggle={() => setExpanded((open) => !open)}
    />
  ) : row.categoryId ? (
    categoryName
  ) : needsReview && uncategorized ? (
    <Text span size="sm" className={styles.status} bg="warning.6">
      <IconAlertTriangle size={14} />
      {t("transactions.uncategorized")}
    </Text>
  ) : null;

  if (wide) {
    return (
      <>
        <Table.Tr
          tabIndex={0}
          onKeyDown={onKeyDown}
          onDoubleClick={canEdit && !pending ? onEdit : undefined}
          className={highlight}
        >
          <Table.Td>{dateLabel}</Table.Td>
          {showAccount && <Table.Td style={cellClip}>{row.accountName}</Table.Td>}
          <Table.Td style={cellClip} {...(!row.approved && { fw: 600 })}>
            <Group gap={0} wrap="nowrap">
              <Group gap={0} wrap="nowrap" style={{ flexShrink: 0 }}>
                {markers}
                {tools}
              </Group>
              <Text
                span
                truncate
                inherit
                title={row.isTransfer ? undefined : (row.payeeName ?? undefined)}
              >
                {payeeText}
              </Text>
            </Group>
          </Table.Td>
          <Table.Td style={cellClip}>{category}</Table.Td>
          <Table.Td c="dimmed" style={cellClip}>
            <Group gap={8} wrap="nowrap">
              {row.memo && (
                <Text truncate inherit style={{ minWidth: 0 }} title={row.memo}>
                  {row.memo}
                </Text>
              )}
              {tags}
            </Group>
          </Table.Td>
          <Table.Td className={theme.numeric}>{outflow}</Table.Td>
          <Table.Td className={theme.numeric}>{inflow}</Table.Td>
          <Table.Td>
            <Group gap={0} wrap="nowrap" justify="flex-end" data-row-actions>
              {approveButton}
              {clearedButton}
            </Group>
          </Table.Td>
        </Table.Tr>
        {isSplit && expanded && (
          <SplitLineRows row={row} categoryNames={categoryNames} showAccount={showAccount} />
        )}
      </>
    );
  }
  const meta = [
    { key: "date", node: dateLabel },
    ...(showAccount ? [{ key: "account", node: row.accountName }] : []),
    ...(category ? [{ key: "category", node: category }] : []),
    ...(payeeText && row.memo ? [{ key: "memo", node: row.memo }] : []),
  ];
  return (
    <Box
      className={[styles.item, highlight].filter(Boolean).join(" ")}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={canEdit && !pending ? onEdit : undefined}
    >
      <Group justify="space-between" wrap="nowrap" gap="xs" align="baseline">
        <Group gap={0} wrap="nowrap" style={{ minWidth: 0, flex: 1 }} align="baseline">
          {markers}
          <Text fw={row.approved ? 500 : 700} truncate>
            {payeeText || row.memo || "–"}
          </Text>
        </Group>
        <Text fw={row.amount < 0 ? 700 : 500} className={theme.numeric}>
          {outflow ? `−${outflow}` : inflow}
        </Text>
      </Group>
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Text size="xs" c="dimmed" className={styles.meta}>
          {meta.map((part, index) => (
            <Fragment key={part.key}>
              {index > 0 && " · "}
              {part.node}
            </Fragment>
          ))}
        </Text>
        <Group gap={0} wrap="nowrap" style={{ flexShrink: 0 }}>
          {tools}
          {approveButton}
          {clearedButton}
        </Group>
      </Group>
      {isSplit && expanded && <SplitLineList row={row} categoryNames={categoryNames} />}
      {tags}
    </Box>
  );
}

/** The bank's balance differs from ours: offer a balancing transaction (ADR 0011). */
function BankDifference({
  workspaceId,
  account,
  bank,
  currency,
  canEdit,
}: {
  workspaceId: string;
  account: Account;
  bank: NonNullable<Account["bank"]>;
  currency: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { money } = useFormat();
  const mutations = useAccountMutations(workspaceId);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const amount = money(bank.difference, currency);
  // Entered but not yet marked as cleared: they don't count towards the comparison, so when their
  // sum equals the difference, the bank simply hasn't booked them yet.
  const open = account.balance - account.clearedBalance;
  return (
    <Alert color="warning" icon={<IconBuildingBank size={16} />}>
      <Stack gap="xs">
        <Text size="sm">
          {t("approval.bankBalance", {
            balance: money(bank.balance, currency),
            difference: amount,
          })}
        </Text>
        <Text size="xs" c="dimmed">
          {t("approval.differenceHint")}
        </Text>
        {open !== 0 && (
          <Text size="sm">
            {t("approval.uncleared", { sum: money(open, currency) })}
            {open === bank.difference && ` ${t("approval.unclearedMatch")}`}
          </Text>
        )}
        {failed && (
          <Text size="sm">
            <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" />{" "}
            {t("approval.adjustFailed")}
          </Text>
        )}
        {canEdit &&
          (confirming ? (
            <Group gap="xs">
              <Text size="sm">{t("approval.adjustConfirm", { amount })}</Text>
              <Button
                size="xs"
                loading={mutations.adjustBalance.isPending}
                onClick={() => {
                  setFailed(false);
                  mutations.adjustBalance.mutate(
                    { id: account.id, memo: t("approval.adjustMemo") },
                    {
                      onSuccess: () => setConfirming(false),
                      onError: () => {
                        setConfirming(false);
                        setFailed(true);
                      },
                    },
                  );
                }}
              >
                {t("approval.adjustYes")}
              </Button>
              <Button size="xs" variant="subtle" onClick={() => setConfirming(false)}>
                {t("accounts.menu.cancel")}
              </Button>
            </Group>
          ) : (
            <Group>
              <Button size="xs" variant="subtle" onClick={() => setConfirming(true)}>
                {t("approval.adjust")}
              </Button>
            </Group>
          ))}
      </Stack>
    </Alert>
  );
}

function AccountMenu({
  workspaceId,
  account,
  currency,
}: {
  workspaceId: string;
  account: Account;
  currency: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const mutations = useAccountMutations(workspaceId);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connections = useBankConnections(workspaceId);
  const connection = connections.data?.connections.find(
    (c) => c.status === "active" && c.bankAccounts.some((b) => b.accountId === account.id),
  );
  const sync = useSyncNow(workspaceId, connection?.id ?? "");

  const run = async (action: () => Promise<unknown>, then?: () => Promise<void>) => {
    setError(null);
    try {
      await action();
      await then?.();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "has_transactions"
          ? t("accounts.menu.hasTransactions")
          : t("accounts.menu.failed"),
      );
    }
    setConfirmDelete(false);
  };

  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" aria-label={t("accounts.menu.edit")}>
            <IconDotsVertical size={18} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => setEditing(true)}>{t("accounts.menu.edit")}</Menu.Item>
          {connection && !account.closedAt && (
            <Menu.Item
              closeMenuOnClick={false}
              disabled={sync.isPending}
              onClick={() => sync.mutate()}
            >
              {t("accounts.menu.syncNow")}
            </Menu.Item>
          )}
          {account.closedAt ? (
            <Menu.Item onClick={() => run(() => mutations.reopen.mutateAsync(account.id))}>
              {t("accounts.menu.reopen")}
            </Menu.Item>
          ) : (
            <Menu.Item onClick={() => run(() => mutations.close.mutateAsync(account.id))}>
              {t("accounts.menu.close")}
            </Menu.Item>
          )}
          <Menu.Item onClick={() => setConfirmDelete(true)}>{t("accounts.menu.delete")}</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {editing && (
        <AccountDialog
          workspaceId={workspaceId}
          currency={currency}
          account={account}
          opened
          onClose={() => setEditing(false)}
        />
      )}
      {(confirmDelete || error) && (
        <Alert
          color="danger"
          icon={<IconAlertTriangle size={16} />}
          pos="fixed"
          bottom={16}
          right={16}
          style={{ zIndex: 300, maxWidth: 360 }}
          withCloseButton
          onClose={() => {
            setConfirmDelete(false);
            setError(null);
          }}
        >
          {confirmDelete ? (
            <Stack gap="xs">
              <Text size="sm">{t("accounts.menu.deleteConfirm", { name: account.name })}</Text>
              <Group>
                <Button
                  color="danger"
                  size="xs"
                  onClick={() =>
                    run(
                      () => mutations.remove.mutateAsync(account.id),
                      () =>
                        navigate({
                          to: "/workspaces/$workspaceId/accounts",
                          params: { workspaceId },
                        }),
                    )
                  }
                >
                  {t("accounts.menu.delete")}
                </Button>
                <Button size="xs" variant="subtle" onClick={() => setConfirmDelete(false)}>
                  {t("accounts.menu.cancel")}
                </Button>
              </Group>
            </Stack>
          ) : (
            error
          )}
        </Alert>
      )}
    </>
  );
}

/** Long texts are clipped with an ellipsis instead of widening the table. */
const cellClip = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;

const HIDE_KEY = "bb.hideReconciled";
const SHOW_SCHEDULED_KEY = "bb.showScheduled";
/** A per-viewer switch of the register; storage may be unavailable, then it lasts until reload. */
function useStoredFlag(key: string, fallback: boolean) {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? fallback : stored === "true";
    } catch {
      return fallback;
    }
  });
  const set = (next: boolean) => {
    setValue(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // Not persisted; the choice still applies until the page is closed.
    }
  };
  return [value, set] as const;
}

/** "Payment ready": what the budget holds for paying the card off (ADR 0016), as of this month. */
function PaymentReady({
  workspaceId,
  categoryId,
  currency,
}: {
  workspaceId: string;
  categoryId: string;
  currency: string;
}) {
  const { t } = useTranslation();
  const { money } = useFormat();
  const month = useQuery(monthQuery(workspaceId, currentMonth()));
  const available = month.data?.categories[categoryId]?.available;
  if (available === undefined) return null;
  return (
    <Tooltip label={t("accounts.paymentReadyHint")} multiline w={260} withArrow>
      <Text size="sm" className={styles.status} bg={available < 0 ? "danger.6" : "transparent"}>
        {available < 0 && <IconAlertTriangle size={15} aria-label={t("transactions.toReview")} />}
        {t("accounts.paymentReady")}: <b>{money(available, currency)}</b>
      </Text>
    </Tooltip>
  );
}
