import { addMonths, categoryLabel, iconsFromNames, type MonthKey } from "@budget-budget/core";
import {
  type CollisionDetection,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  pointerWithin,
} from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Button,
  Card,
  Group,
  Loader,
  Menu,
  Paper,
  Popover,
  Stack,
  Switch,
  Table,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconBuildingBank,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCreditCard,
  IconGripVertical,
  IconInfoCircle,
  IconPencil,
  IconPlus,
  IconTarget,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../budget-settings.ts";
import { DragHandle, useDragAccessibility, useDragSensors, useSortableItem } from "../dnd.tsx";
import { useFormat } from "../i18n/format.ts";
import { useOnline } from "../offline/network.ts";
import { OfflineNotice } from "../offline/status.tsx";
import { toReviewCountQuery } from "../routes/accounts/queries.ts";
import { BankAttentionBanner } from "../routes/bank/attention-banner.tsx";
import { useCurrentWorkspace, useWorkspaceId } from "../routes/workspaces.tsx";
import shared from "../theme.module.css";
import { AssignDialog } from "./assign-dialog.tsx";
import { AssignedInput } from "./assigned-input.tsx";
import css from "./budget.module.css";
import {
  type CategoryGroup,
  type CategoryList,
  categoriesQuery,
  currentMonth,
  type MonthData,
  monthQuery,
  parseMonthParam,
  useBudgetActions,
} from "./data.ts";
import { DebtDialog } from "./debt-dialog.tsx";
import {
  DeleteCategoryDialog,
  DeleteGroupDialog,
  InlineName,
  MoveForm,
  NameInput,
} from "./dialogs.tsx";
import {
  type CategoryFilter,
  countCategories,
  filterGroups,
  matchesFilter,
  parseFilterParam,
} from "./filter.ts";
import { FilterControl } from "./filter-control.tsx";
import { IconPicker } from "./icon-picker.tsx";
import {
  type QuickAssign,
  QuickAssignItems,
  QuickAssignMenu,
  useQuickAssign,
} from "./quick-assign.tsx";
import {
  applyLayout,
  arrayMove,
  containerOf,
  type Layout,
  layoutOf,
  moveToContainer,
  sameLayout,
} from "./reorder.ts";
import { RowMenu } from "./row-menu.tsx";
import { TargetDialog } from "./target-dialog.tsx";
import { TargetIndicator } from "./target-indicator.tsx";
import { targetSummary } from "./target-summary.ts";
import { useTargetActions } from "./targets.ts";

type Actions = ReturnType<typeof useBudgetActions>;
type Adding = { kind: "group" } | { kind: "category"; groupId: string } | null;
/** What a category row can do with its target (docs/domain/budgeting.md#targets) and quick assign. */
type TargetHandlers = {
  edit: (category: { id: string; name: string }) => void;
  /** Assigns what the targets need to these categories. */
  assignNeeded: (categoryIds: string[]) => void;
  /** History averages for the quick assign menus. */
  quick: QuickAssign;
};

/** How the table is presented: narrow screens get a compact list, the edit mode reveals the tools. */
type View = {
  /** Narrow screen: name and target on the left, available and activity on the right. */
  mobile: boolean;
  /** Reordering, renaming in place and the row menus; targets are hidden meanwhile. */
  editMode: boolean;
  collapsed: ReadonlySet<string>;
  /** Which categories to show (always "all" in the edit mode). */
  filter: CategoryFilter;
  clearFilter: () => void;
  toggleCollapsed: (groupId: string) => void;
  /** Tap on a category name (narrow screen): open the assign dialog. */
  askAssign: (category: { id: string; name: string }) => void;
  /** Menu: link the category to a loan account or change the link (ADR 0020). */
  askDebt: (category: { id: string; name: string; debtAccountId: string | null }) => void;
};

/** The budget screen: the home screen of the app (docs/vision.md, principle 2). */
export function BudgetOverviewPage() {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { month?: string; filter?: string };
  const today = currentMonth();
  const month = parseMonthParam(search.month) ?? today;
  const filterParam = parseFilterParam(search.filter) ?? "all";
  /** Month and filter live in the URL; "this month" and "all" are the defaults and omitted. */
  const goTo = (next: MonthKey, filter: CategoryFilter = filterParam) =>
    navigate({
      to: "/workspaces/$workspaceId",
      params: { workspaceId },
      search: {
        ...(next !== today && { month: next }),
        ...(filter !== "all" && { filter }),
      },
      replace: filter !== filterParam,
    });

  const online = useOnline();
  const categories = useQuery(categoriesQuery(workspaceId));
  const data = useQuery({ ...monthQuery(workspaceId, month), placeholderData: (prev) => prev });
  const reviewCount = useQuery(toReviewCountQuery(workspaceId)).data?.count ?? 0;
  const actions = useBudgetActions(workspaceId, month);
  const targetActions = useTargetActions(workspaceId, month);
  const quick = useQuickAssign(workspaceId, month);
  const [targetFor, setTargetFor] = useState<{ id: string; name: string } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const mobile = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const [editMode, setEditMode] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [assignFor, setAssignFor] = useState<{ id: string; name: string } | null>(null);
  const [debtFor, setDebtFor] = useState<{
    id: string;
    name: string;
    debtAccountId: string | null;
  } | null>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [deletingCategory, setDeletingCategory] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [deletingGroup, setDeletingGroup] = useState<{ id: string; name: string } | null>(null);

  const currency = useCurrency();
  if (!budget) return null;
  const canEdit = budget.role !== "viewer";
  const money = (amount: number) => format.money(amount, currency);
  const list = categories.data;
  const summary = data.data;

  if (!online && (!list || !summary)) return <OfflineNotice kind="cannotLoad" />;
  if (categories.isError || data.isError) {
    return (
      <Alert icon={<IconAlertTriangle size={16} />} color="danger">
        {t("budgetScreen.loadFailed")}
      </Alert>
    );
  }
  if (!list || !summary) {
    return (
      <Group justify="center" py="xl">
        <Loader />
      </Group>
    );
  }

  const ready = summary.readyToAssign;
  const overspentCount = Object.values(summary.categories).filter((c) => c.available < 0).length;
  const toggleCollapsed = (groupId: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(groupId)) next.add(groupId);
      return next;
    });
  /** The edit mode works on the full list, so it suspends the filter. */
  const filter = canEdit && editMode ? "all" : filterParam;
  const view: View = {
    mobile,
    editMode: canEdit && editMode,
    collapsed,
    filter,
    clearFilter: () => goTo(month, "all"),
    toggleCollapsed,
    askAssign: canEdit ? setAssignFor : () => {},
    askDebt: setDebtFor,
  };
  const matches = countCategories(
    filterGroups(list.groups, filter, summary.categories, showHidden),
  );
  const hasHidden = list.groups.some((g) => g.hidden || g.categories.some((c) => c.hidden));

  return (
    <Stack gap="xs">
      <BankAttentionBanner />
      <Group justify="space-between" align="center" wrap="wrap">
        <Group className={css.month} gap={4}>
          <ActionIcon
            variant="subtle"
            aria-label={t("budgetScreen.prevMonth")}
            onClick={() => goTo(addMonths(month, -1))}
          >
            <IconChevronLeft size={18} />
          </ActionIcon>
          <Title order={3} miw={170} ta="center">
            {format.month(month)}
          </Title>
          <ActionIcon
            variant="subtle"
            aria-label={t("budgetScreen.nextMonth")}
            onClick={() => goTo(addMonths(month, 1))}
          >
            <IconChevronRight size={18} />
          </ActionIcon>
          {month !== today && (
            <Button variant="subtle" size="xs" onClick={() => goTo(today)}>
              {t("budgetScreen.thisMonth")}
            </Button>
          )}
        </Group>
        <Group gap={6}>
          {canEdit && summary.neededTotal > 0 && (
            <Button.Group>
              <Button
                variant="light"
                size="xs"
                className={css.splitMain}
                leftSection={<IconTarget size={14} />}
                onClick={() => void targetActions.assignNeeded(undefined, true)}
              >
                {t(mobile ? "targets.assignShort" : "targets.assignAvailable", {
                  amount: money(Math.min(summary.neededTotal, Math.max(0, ready))),
                })}
              </Button>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon
                    variant="light"
                    size={26}
                    aria-label={t("targets.assignMore")}
                    className={css.split}
                  >
                    <IconChevronDown size={14} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<IconTarget size={14} />}
                    onClick={() => void targetActions.assignNeeded()}
                  >
                    {t("targets.assignAll", { amount: money(summary.neededTotal) })}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Button.Group>
          )}
          {canEdit && (
            <QuickAssignMenu
              ids={list.groups.flatMap((g) =>
                g.hidden ? [] : g.categories.filter((c) => !c.hidden).map((c) => c.id),
              )}
              quick={quick}
              money={money}
            />
          )}
          {hasHidden && (
            <Switch
              size="sm"
              label={t("budgetScreen.showHidden")}
              checked={showHidden}
              onChange={(e) => setShowHidden(e.currentTarget.checked)}
            />
          )}
        </Group>
      </Group>

      <Paper
        withBorder
        px="sm"
        py={6}
        radius="sm"
        {...(ready < 0 && { bg: "danger" })}
        data-testid="ready-to-assign"
      >
        <Group justify="space-between" align="center" wrap="wrap">
          <div>
            <Text size="sm" c="dimmed">
              {t("budgetScreen.readyToAssign")}
            </Text>
            <Text fz={24} fw={700} lh={1.1}>
              {ready < 0 && <IconAlertTriangle size={18} />}
              {money(ready)}
            </Text>
          </div>
          <Text size="sm" maw={430}>
            {ready < 0
              ? t("budgetScreen.readyNegative")
              : ready === 0
                ? t("budgetScreen.readyZero")
                : t("budgetScreen.readyPositive")}
          </Text>
        </Group>
      </Paper>

      {actions.error && (
        <Alert
          icon={<IconAlertTriangle size={16} />}
          color="danger"
          withCloseButton
          onClose={actions.clearError}
        >
          {t("budgetScreen.actionFailed")}
        </Alert>
      )}
      {overspentCount > 0 && (
        <Alert
          className={css.alert}
          px="xs"
          py={4}
          color="danger"
          icon={<IconAlertTriangle size={16} />}
        >
          {t("budgetScreen.overspent", { count: overspentCount, amount: money(summary.overspent) })}
        </Alert>
      )}
      {(summary.uncategorized.count > 0 || reviewCount > 0) && (
        <Alert
          className={css.alert}
          px="xs"
          py={4}
          color="warning"
          icon={<IconInfoCircle size={16} />}
        >
          {summary.uncategorized.count > 0
            ? t("budgetScreen.uncategorized", {
                count: summary.uncategorized.count,
                amount: money(summary.uncategorized.sum),
              })
            : t("budgetScreen.unapproved", { count: reviewCount })}{" "}
          <Anchor
            inherit
            renderRoot={(props) => (
              <Link
                to="/workspaces/$workspaceId/accounts"
                params={{ workspaceId }}
                search={{ review: true }}
                {...props}
              />
            )}
          >
            {t("transactions.toReview")} ({reviewCount})
          </Anchor>
        </Alert>
      )}

      {view.editMode && <IconsFromNamesHint list={list} onConvert={actions.iconsFromNames} />}

      {list.groups.length === 0 && adding?.kind !== "group" ? (
        <Card withBorder padding="lg">
          <Stack gap="sm" align="flex-start">
            <Title order={4}>{t("budgetScreen.emptyTitle")}</Title>
            <Text size="sm">{t("budgetScreen.emptyBody")}</Text>
            {canEdit ? (
              <Group>
                <Button onClick={() => actions.applyStarter(i18n.language === "en" ? "en" : "de")}>
                  {t("budgetScreen.useStarter")}
                </Button>
                <Button variant="subtle" onClick={() => setAdding({ kind: "group" })}>
                  {t("budgetScreen.createOwn")}
                </Button>
              </Group>
            ) : (
              <Text size="sm" c="dimmed">
                {t("budgetScreen.readOnly")}
              </Text>
            )}
          </Stack>
        </Card>
      ) : (
        <Stack gap="xs">
          {!view.editMode && (
            <FilterControl
              value={filter}
              onChange={(next) => goTo(month, next)}
              mobile={mobile}
              matches={matches}
            />
          )}
          <CategoryTable
            list={list}
            summary={summary}
            currency={currency}
            canEdit={canEdit}
            showHidden={showHidden}
            actions={actions}
            view={view}
            adding={adding}
            setAdding={setAdding}
            askDeleteCategory={setDeletingCategory}
            askDeleteGroup={setDeletingGroup}
            targets={{
              edit: setTargetFor,
              assignNeeded: (ids) => void targetActions.assignNeeded(ids),
              quick,
            }}
          />
        </Stack>
      )}

      {canEdit && list.groups.length > 0 && (
        <Group justify="space-between">
          <Button
            variant={view.editMode ? "filled" : "light"}
            size="xs"
            leftSection={view.editMode ? <IconCheck size={14} /> : <IconPencil size={14} />}
            onClick={() => {
              setEditMode(!editMode);
              setAdding(null);
            }}
          >
            {view.editMode ? t("budgetScreen.editDone") : t("budgetScreen.edit")}
          </Button>
          {view.editMode && adding?.kind !== "group" && (
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconPlus size={14} />}
              onClick={() => setAdding({ kind: "group" })}
            >
              {t("categories.addGroup")}
            </Button>
          )}
        </Group>
      )}

      <DeleteCategoryDialog
        category={deletingCategory}
        list={list}
        onDelete={actions.deleteCategory}
        onClose={() => setDeletingCategory(null)}
      />
      <AssignDialog
        category={assignFor}
        assigned={(assignFor && summary.categories[assignFor.id]?.assigned) || 0}
        currency={currency}
        onSave={actions.assign}
        onClose={() => setAssignFor(null)}
      />
      <DebtDialog
        category={debtFor}
        onSave={actions.setDebtAccount}
        onClose={() => setDebtFor(null)}
      />
      <TargetDialog
        category={targetFor}
        target={(targetFor && summary.categories[targetFor.id]?.target) || null}
        currency={currency}
        onSave={targetActions.saveTarget}
        onRemove={targetActions.removeTarget}
        onClose={() => setTargetFor(null)}
      />
      <DeleteGroupDialog
        group={deletingGroup}
        onDelete={actions.deleteGroup}
        onClose={() => setDeletingGroup(null)}
      />
    </Stack>
  );
}

/** Edit mode: offers to turn emojis at the start of category names into icons (user-triggered). */
function IconsFromNamesHint({ list, onConvert }: { list: CategoryList; onConvert: () => void }) {
  const { t } = useTranslation();
  // The server leaves card payment categories alone (they are matched to the card by name).
  const count = iconsFromNames(
    list.groups.flatMap((g) => g.categories).filter((c) => !c.paymentAccountId),
  ).length;
  if (count === 0) return null;
  return (
    <Alert
      px="xs"
      py={5}
      color="info"
      icon={<IconInfoCircle size={16} />}
      data-testid="icons-from-names"
    >
      <Group justify="space-between" gap="sm">
        <Text size="sm">{t("categories.iconsFromNames", { count })}</Text>
        <Button size="xs" variant="light" onClick={onConvert}>
          {t("categories.iconsFromNamesAction")}
        </Button>
      </Group>
    </Alert>
  );
}

function Amount({
  value,
  money,
  signal,
  bold,
  size = "sm",
}: {
  value: number;
  money: string;
  signal?: boolean;
  /** Group totals are bold in every column; otherwise only negative balances are. */
  bold?: boolean;
  size?: string;
}) {
  const { t } = useTranslation();
  const overspent = signal && value < 0;
  return (
    <Text
      component="span"
      size={size}
      fw={bold || (signal && value < 0) ? 700 : undefined}
      className={overspent ? css.overspent : css.amount}
    >
      {overspent && (
        <IconAlertTriangle size={15} role="img" aria-label={t("budgetScreen.filter.overspent")} />
      )}
      {money}
    </Text>
  );
}

/** Columns of the budget table: the narrow list has two (plus the menu for editors). */
function columnCount(view: View, canEdit: boolean) {
  if (!view.mobile) return 5;
  return canEdit ? 3 : 2;
}

/**
 * Whether rows get their "…" menu: for editors. On narrow screens it only offers assigning
 * (what's needed, quick assign) until the edit mode adds the structure tools.
 */
const hasMenu = (canEdit: boolean) => canEdit;
/** Whether the menus offer the structure tools (targets, hide, move, delete): not on narrow screens outside the edit mode. */
const hasStructureMenu = (view: View) => !view.mobile || view.editMode;

/** Available (large) with the month's activity below, the right half of a narrow row. */
function AvailableStack({
  available,
  activity,
  money,
  children,
}: {
  available: number;
  activity: number;
  money: (amount: number) => string;
  /** Replaces the plain available amount (it opens the move form). */
  children?: ReactNode;
}) {
  return (
    <Stack gap={0} align="flex-end">
      {children ?? <Amount value={available} money={money(available)} signal size="sm" />}
      <Text size="xs" c="dimmed">
        {money(activity)}
      </Text>
    </Stack>
  );
}

function GroupRows({
  group,
  groups,
  list,
  summary,
  currency,
  canEdit,
  showHidden,
  actions,
  view,
  adding,
  setAdding,
  askDeleteCategory,
  askDeleteGroup,
  targets,
}: {
  group: CategoryGroup;
  groups: CategoryGroup[];
  list: CategoryList;
  summary: MonthData;
  currency: string;
  canEdit: boolean;
  showHidden: boolean;
  actions: Actions;
  view: View;
  adding: Adding;
  setAdding: (a: Adding) => void;
  askDeleteCategory: (c: { id: string; name: string }) => void;
  askDeleteGroup: (g: { id: string; name: string }) => void;
  targets: TargetHandlers;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const money = (amount: number) => format.money(amount, currency);
  const [moveFor, setMoveFor] = useState<string | null>(null);

  const totals = { assigned: 0, activity: 0, available: 0 };
  for (const c of group.categories) {
    const row = summary.categories[c.id];
    if (!row) continue;
    totals.assigned += row.assigned;
    totals.activity += row.activity;
    totals.available += row.available;
  }
  const editMode = canEdit && view.editMode;
  const menu = hasMenu(canEdit);
  const structure = hasStructureMenu(view);
  const cols = columnCount(view, canEdit);
  const open = !view.collapsed.has(group.id);
  const sortable = useSortableItem(group.id, "group", !editMode);
  const visibleCategories = open
    ? group.categories.filter(
        (c) => (showHidden || !c.hidden) && matchesFilter(view.filter, summary.categories[c.id]),
      )
    : [];
  // Why an open group shows no rows: nothing in it, or everything is hidden / filtered out.
  const hiddenCount = showHidden ? 0 : group.categories.filter((c) => c.hidden).length;
  const filteredCount = group.categories.filter(
    (c) => (showHidden || !c.hidden) && !matchesFilter(view.filter, summary.categories[c.id]),
  ).length;
  const emptyNote =
    group.categories.length === 0
      ? t("budgetScreen.noCategory")
      : [
          filteredCount > 0 && t("budgetScreen.filteredOut", { count: filteredCount }),
          hiddenCount > 0 && t("budgetScreen.hiddenCategories", { count: hiddenCount }),
        ]
          .filter(Boolean)
          .join(", ");
  const otherGroups = groups.filter((g) => g.id !== group.id);
  // What the group's quick assign options act on: its categories that are not hidden.
  const assignable = group.categories.filter((c) => !c.hidden).map((c) => c.id);
  const neededInGroup = assignable.reduce(
    (sum, id) => sum + (summary.categories[id]?.target?.needed ?? 0),
    0,
  );

  return (
    <Table.Tbody ref={sortable.ref} style={sortable.style}>
      <Table.Tr bg="gray.2" opacity={group.hidden ? 0.6 : 1}>
        <Table.Td>
          <NameCell
            handle={
              <>
                {editMode && (
                  <DragHandle
                    handle={sortable.handle}
                    label={t("dnd.handle", { name: group.name })}
                    tabStop={false}
                  />
                )}
                <ActionIcon
                  variant="subtle"
                  size={28}
                  aria-label={t(open ? "budgetScreen.collapse" : "budgetScreen.expand", {
                    name: group.name,
                  })}
                  aria-expanded={open}
                  onClick={() => view.toggleCollapsed(group.id)}
                >
                  <IconChevronDown
                    size={16}
                    style={{ transform: open ? undefined : "rotate(-90deg)" }}
                  />
                </ActionIcon>
              </>
            }
          >
            {editMode ? (
              <NameInput
                key={group.name}
                value={group.name}
                label={t("categories.groupName")}
                onSubmit={(name) => actions.renameGroup(group.id, name)}
              />
            ) : (
              <UnstyledButton onClick={() => view.toggleCollapsed(group.id)} tabIndex={-1}>
                <Text fw={700} size="sm">
                  {group.name}
                </Text>
              </UnstyledButton>
            )}
          </NameCell>
        </Table.Td>
        {view.mobile ? (
          <Table.Td className={shared.numeric}>
            <AvailableStack available={totals.available} activity={totals.activity} money={money}>
              <Amount
                value={totals.available}
                money={money(totals.available)}
                signal
                bold
                size="md"
              />
            </AvailableStack>
          </Table.Td>
        ) : (
          <>
            <Table.Td className={shared.numeric}>
              <Text size="sm" fw={700} component="span" className={css.assignedTotal}>
                {money(totals.assigned)}
              </Text>
            </Table.Td>
            <Table.Td className={shared.numeric}>
              <Text size="sm" fw={700} component="span">
                {money(totals.activity)}
              </Text>
            </Table.Td>
            <Table.Td className={shared.numeric}>
              <Amount value={totals.available} money={money(totals.available)} signal bold />
            </Table.Td>
          </>
        )}
        {menu && (
          <Table.Td>
            <RowMenu label={group.name} onOpen={targets.quick.request}>
              {assignable.length > 0 && (
                <QuickAssignItems
                  scope={{ ids: assignable, request: assignable }}
                  needed={neededInGroup}
                  onAssignNeeded={() => targets.assignNeeded(assignable)}
                  quick={targets.quick}
                  money={money}
                />
              )}
              {structure && (
                <>
                  <Menu.Item
                    leftSection={<IconPlus size={14} />}
                    onClick={() => setAdding({ kind: "category", groupId: group.id })}
                  >
                    {t("categories.addCategory")}
                  </Menu.Item>
                  <Menu.Item onClick={() => actions.hideGroup(group.id, !group.hidden)}>
                    {group.hidden ? t("categories.unhide") : t("categories.hide")}
                  </Menu.Item>
                  <Tooltip
                    label={t("categories.groupNotEmpty")}
                    disabled={group.categories.length === 0}
                    position="left"
                  >
                    <Box>
                      <Menu.Item
                        leftSection={<IconTrash size={15} />}
                        disabled={group.categories.length > 0}
                        onClick={() => askDeleteGroup({ id: group.id, name: group.name })}
                      >
                        {t("categories.delete")}
                      </Menu.Item>
                    </Box>
                  </Tooltip>
                </>
              )}
            </RowMenu>
          </Table.Td>
        )}
      </Table.Tr>

      {open && visibleCategories.length === 0 && (
        <Table.Tr>
          <Table.Td colSpan={cols}>
            <Text size="sm" c="dimmed">
              {emptyNote}
            </Text>
          </Table.Td>
        </Table.Tr>
      )}

      <SortableContext
        items={visibleCategories.map((c) => c.id)}
        strategy={verticalListSortingStrategy}
      >
        {visibleCategories.map((category) => {
          const row = summary.categories[category.id] ?? {
            assigned: 0,
            activity: 0,
            available: 0,
            target: null,
          };
          const label = categoryLabel(category);
          const availableAmount = (
            <Amount value={row.available} money={money(row.available)} signal size="sm" />
          );
          const availableCell = canEdit ? (
            <Popover
              opened={moveFor === category.id}
              onChange={(isOpen) => setMoveFor(isOpen ? category.id : null)}
              position="bottom-end"
              withinPortal
              trapFocus
            >
              <Popover.Target>
                <Anchor
                  component="button"
                  type="button"
                  underline="hover"
                  tabIndex={-1}
                  aria-label={t("budgetScreen.move.open", { name: category.name })}
                  onClick={() => setMoveFor(moveFor === category.id ? null : category.id)}
                >
                  {availableAmount}
                </Anchor>
              </Popover.Target>
              <Popover.Dropdown>
                <MoveForm
                  categoryId={category.id}
                  name={label}
                  available={row.available}
                  currency={currency}
                  list={list}
                  busy={false}
                  onSubmit={actions.move}
                  onClose={() => setMoveFor(null)}
                />
              </Popover.Dropdown>
            </Popover>
          ) : (
            availableAmount
          );
          const name = (
            <Text size="sm" component="span">
              {category.icon && <span aria-hidden="true">{category.icon} </span>}
              {category.name}
              {row.target && (
                <>
                  {" "}
                  <Text span c="dimmed" className={css.summary} data-testid="target-summary">
                    {row.target.funded && (
                      <IconCheck
                        className={css.funded}
                        size={14}
                        role="img"
                        aria-label={t("targets.funded")}
                      />
                    )}
                    {targetSummary(row.target, t, {
                      money: (amount) =>
                        format.money(amount, currency, { trimWholeFraction: true }),
                      month: format.month,
                    })}
                  </Text>
                </>
              )}
            </Text>
          );
          return (
            <SortableTr
              key={category.id}
              id={category.id}
              disabled={!editMode}
              opacity={category.hidden || group.hidden ? 0.6 : 1}
            >
              {(handle) => (
                <>
                  <Table.Td pl="xs">
                    <NameCell
                      handle={
                        editMode && (
                          <DragHandle
                            handle={handle}
                            label={t("dnd.handle", { name: category.name })}
                            tabStop={false}
                          />
                        )
                      }
                    >
                      {editMode ? (
                        <Group gap={4} wrap="nowrap">
                          <IconPicker
                            icon={category.icon}
                            name={category.name}
                            onChange={(icon) => actions.setCategoryIcon(category.id, icon)}
                          />
                          <Box className={css.name}>
                            <NameInput
                              key={category.name}
                              value={category.name}
                              label={t("categories.categoryName")}
                              onSubmit={(next) => actions.renameCategory(category.id, next)}
                            />
                          </Box>
                        </Group>
                      ) : (
                        <>
                          {view.mobile && canEdit ? (
                            <UnstyledButton
                              onClick={() => view.askAssign({ id: category.id, name: label })}
                              aria-label={t("budgetScreen.assignedFor", { name: category.name })}
                            >
                              {name}
                            </UnstyledButton>
                          ) : (
                            name
                          )}
                          {category.paymentAccountId && (
                            <Tooltip
                              label={t("budgetScreen.paymentCategoryHint")}
                              multiline
                              w={260}
                              withArrow
                            >
                              <IconCreditCard
                                size={14}
                                aria-label={t("budgetScreen.paymentCategory")}
                              />
                            </Tooltip>
                          )}
                          {category.debtAccountId && (
                            <Tooltip label={t("debt.hint")} multiline w={260} withArrow>
                              <IconBuildingBank size={14} aria-label={t("debt.marker")} />
                            </Tooltip>
                          )}
                          {row.target && (
                            <TargetIndicator target={row.target} money={money(row.target.needed)} />
                          )}
                        </>
                      )}
                    </NameCell>
                  </Table.Td>
                  {view.mobile ? (
                    <Table.Td className={shared.numeric}>
                      <AvailableStack
                        available={row.available}
                        activity={row.activity}
                        money={money}
                      >
                        {availableCell}
                      </AvailableStack>
                    </Table.Td>
                  ) : (
                    <>
                      <Table.Td className={shared.numeric}>
                        {canEdit ? (
                          <AssignedInput
                            value={row.assigned}
                            currency={currency}
                            label={t("budgetScreen.assignedFor", { name: category.name })}
                            onCommit={(amount) => actions.assign(category.id, amount)}
                          />
                        ) : (
                          <Amount value={row.assigned} money={money(row.assigned)} />
                        )}
                      </Table.Td>
                      <Table.Td className={shared.numeric}>
                        <Amount value={row.activity} money={money(row.activity)} />
                      </Table.Td>
                      <Table.Td className={shared.numeric}>{availableCell}</Table.Td>
                    </>
                  )}
                  {menu && (
                    <Table.Td>
                      <RowMenu label={category.name} onOpen={targets.quick.request}>
                        {structure && (
                          <Menu.Item onClick={() => targets.edit({ id: category.id, name: label })}>
                            {row.target ? t("targets.edit") : t("targets.set")}
                          </Menu.Item>
                        )}
                        <QuickAssignItems
                          scope={{ ids: [category.id], request: [category.id] }}
                          needed={row.target?.needed ?? 0}
                          onAssignNeeded={() => targets.assignNeeded([category.id])}
                          quick={targets.quick}
                          money={money}
                        />
                        {structure && !category.paymentAccountId && (
                          <Menu.Item
                            onClick={() =>
                              view.askDebt({
                                id: category.id,
                                name: label,
                                debtAccountId: category.debtAccountId,
                              })
                            }
                          >
                            {category.debtAccountId ? t("debt.menuChange") : t("debt.menuLink")}
                          </Menu.Item>
                        )}
                        {structure && (
                          <Menu.Item
                            onClick={() => actions.hideCategory(category.id, !category.hidden)}
                          >
                            {category.hidden ? t("categories.unhide") : t("categories.hide")}
                          </Menu.Item>
                        )}
                        {structure && otherGroups.length > 0 && (
                          <Menu.Sub>
                            <Menu.Sub.Target>
                              <Menu.Sub.Item>{t("categories.moveToGroup")}</Menu.Sub.Item>
                            </Menu.Sub.Target>
                            <Menu.Sub.Dropdown>
                              {otherGroups.map((g) => (
                                <Menu.Item
                                  key={g.id}
                                  onClick={() => actions.moveCategoryToGroup(category.id, g.id)}
                                >
                                  {g.name}
                                </Menu.Item>
                              ))}
                            </Menu.Sub.Dropdown>
                          </Menu.Sub>
                        )}
                        {structure && !category.paymentAccountId && !category.debtAccountId && (
                          <Menu.Item
                            leftSection={<IconTrash size={15} />}
                            onClick={() => askDeleteCategory({ id: category.id, name: label })}
                          >
                            {t("categories.delete")}
                          </Menu.Item>
                        )}
                      </RowMenu>
                    </Table.Td>
                  )}
                </>
              )}
            </SortableTr>
          );
        })}
      </SortableContext>

      {open && adding?.kind === "category" && adding.groupId === group.id && (
        <Table.Tr>
          <Table.Td colSpan={cols} pl="lg">
            <InlineName
              label={t("categories.categoryName")}
              onSubmit={(name) => {
                actions.addCategory(group.id, name);
                setAdding(null);
              }}
              onCancel={() => setAdding(null)}
            />
          </Table.Td>
        </Table.Tr>
      )}
    </Table.Tbody>
  );
}

/** Drag handle (if any) next to the name. */
function NameCell({ handle, children }: { handle: ReactNode; children: ReactNode }) {
  return (
    <Group gap={4} wrap="nowrap">
      {handle}
      <Box className={`${css.name} ${css.nameCell}`}>{children}</Box>
    </Group>
  );
}

function SortableTr({
  id,
  disabled,
  opacity,
  children,
}: {
  id: string;
  disabled: boolean;
  opacity: number;
  children: (handle: ReturnType<typeof useSortableItem>["handle"]) => ReactNode;
}) {
  const sortable = useSortableItem(id, "category", disabled);
  const { opacity: dragging, ...style } = sortable.style;
  return (
    <Table.Tr className={css.row} ref={sortable.ref} style={style} opacity={dragging ?? opacity}>
      {children(sortable.handle)}
    </Table.Tr>
  );
}

/**
 * While dragging a category, the pointer decides: the category under it, else the group under it
 * (which also covers empty groups); by keyboard the nearest category.
 */
const collision: CollisionDetection = (args) => {
  const containers = args.droppableContainers;
  const ofKind = (kind: string) => containers.filter((c) => c.data.current?.kind === kind);
  if (args.active.data.current?.kind === "group") {
    return closestCenter({ ...args, droppableContainers: ofKind("group") });
  }
  const categories = ofKind("category");
  const hit = pointerWithin({ ...args, droppableContainers: categories });
  if (hit.length > 0) return hit;
  const group = pointerWithin({ ...args, droppableContainers: ofKind("group") });
  if (group.length > 0) return group;
  return closestCenter({ ...args, droppableContainers: categories });
};

/** The budget table with drag and drop for groups and categories (moving between groups too). */
function CategoryTable({
  list,
  summary,
  currency,
  canEdit,
  showHidden,
  actions,
  view,
  adding,
  setAdding,
  askDeleteCategory,
  askDeleteGroup,
  targets,
}: {
  list: CategoryList;
  summary: MonthData;
  currency: string;
  canEdit: boolean;
  showHidden: boolean;
  actions: Actions;
  view: View;
  adding: Adding;
  setAdding: (a: Adding) => void;
  askDeleteCategory: (c: { id: string; name: string }) => void;
  askDeleteGroup: (g: { id: string; name: string }) => void;
  targets: TargetHandlers;
}) {
  const { t } = useTranslation();
  const sensors = useDragSensors();
  /** The layout while a drag is under way (a category may already sit in another group). */
  const [draft, setDraft] = useState<Layout | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  const shown = draft ? applyLayout(list, draft) : list;
  const matching = new Set(
    filterGroups(shown.groups, view.filter, summary.categories, showHidden).map((g) => g.id),
  );
  const visibleGroups = shown.groups.filter(
    (g) => (showHidden || !g.hidden) && (view.filter === "all" || matching.has(g.id)),
  );
  const activeGroup = shown.groups.find((g) => g.id === activeId);
  const activeCategory = shown.groups.flatMap((g) => g.categories).find((c) => c.id === activeId);

  const accessibility = useDragAccessibility((id) => {
    const group = shown.groups.find((g) => g.id === id);
    if (group) {
      return {
        name: group.name,
        position: visibleGroups.indexOf(group) + 1,
        count: visibleGroups.length,
      };
    }
    for (const g of shown.groups) {
      const visible = g.categories.filter((c) => showHidden || !c.hidden);
      const category = visible.find((c) => c.id === id);
      if (category) {
        return {
          name: category.name,
          position: visible.indexOf(category) + 1,
          count: visible.length,
        };
      }
    }
    return null;
  });

  const reset = () => {
    setDraft(null);
    setActiveId(null);
  };
  const onDragStart = ({ active }: DragStartEvent) => {
    setActiveId(String(active.id));
    setDraft(layoutOf(list));
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || active.data.current?.kind !== "category") return;
    const rect = active.rect.current.translated;
    const below = rect ? rect.top > over.rect.top + over.rect.height / 2 : false;
    setDraft((current) =>
      current ? moveToContainer(current, String(active.id), String(over.id), below) : current,
    );
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const start = layoutOf(list);
    const current = draft ?? start;
    reset();
    if (!over) return;
    const id = String(active.id);
    const overId = String(over.id);
    if (active.data.current?.kind === "group") {
      const from = current.groups.indexOf(id);
      const to = current.groups.indexOf(overId);
      if (to < 0 || from === to) return;
      actions.dropGroup({ ...current, groups: arrayMove(current.groups, from, to) });
      return;
    }
    const group = containerOf(current, id);
    if (!group) return;
    let next = current;
    const ids = current.categories[group] ?? [];
    if (overId !== id && !current.groups.includes(overId) && ids.includes(overId)) {
      next = {
        ...current,
        categories: {
          ...current.categories,
          [group]: arrayMove(ids, ids.indexOf(id), ids.indexOf(overId)),
        },
      };
    }
    if (sameLayout(next, start)) return;
    actions.dropCategory(next, id, group, group !== containerOf(start, id));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      accessibility={accessibility}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={reset}
    >
      <Table
        className={css.table}
        horizontalSpacing="xs"
        verticalSpacing={3}
        highlightOnHover={false}
        stickyHeader
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t("budgetScreen.category")}</Table.Th>
            {view.mobile ? (
              <Table.Th className={css.mobileHeading}>
                {t("budgetScreen.availableActivity")}
              </Table.Th>
            ) : (
              <>
                <Table.Th w="10rem" className={shared.numeric}>
                  {t("budgetScreen.assigned")}
                </Table.Th>
                <Table.Th className={shared.numeric}>{t("budgetScreen.activity")}</Table.Th>
                <Table.Th className={shared.numeric}>{t("budgetScreen.available")}</Table.Th>
              </>
            )}
            {hasMenu(canEdit) && <Table.Th w={36} />}
          </Table.Tr>
        </Table.Thead>
        <SortableContext
          items={visibleGroups.map((g) => g.id)}
          strategy={verticalListSortingStrategy}
        >
          {visibleGroups.map((group) => (
            <GroupRows
              key={group.id}
              group={group}
              groups={shown.groups}
              list={list}
              summary={summary}
              currency={currency}
              canEdit={canEdit}
              showHidden={showHidden}
              actions={actions}
              view={view}
              adding={adding}
              setAdding={setAdding}
              askDeleteCategory={askDeleteCategory}
              askDeleteGroup={askDeleteGroup}
              targets={targets}
            />
          ))}
        </SortableContext>
        {view.filter !== "all" && visibleGroups.length === 0 && (
          <Table.Tbody>
            <Table.Tr>
              <Table.Td colSpan={columnCount(view, canEdit)}>
                <Stack gap="xs" align="center" py="md" data-testid="filter-empty">
                  <Text size="sm" c="dimmed">
                    {t(`budgetScreen.filter.empty.${view.filter}`)}
                  </Text>
                  <Button variant="subtle" size="xs" onClick={view.clearFilter}>
                    {t("budgetScreen.filter.show")}
                  </Button>
                </Stack>
              </Table.Td>
            </Table.Tr>
          </Table.Tbody>
        )}
        {adding?.kind === "group" && (
          <Table.Tbody>
            <Table.Tr>
              <Table.Td colSpan={columnCount(view, canEdit)}>
                <InlineName
                  label={t("categories.groupName")}
                  onSubmit={(name) => {
                    actions.addGroup(name);
                    setAdding(null);
                  }}
                  onCancel={() => setAdding(null)}
                />
              </Table.Td>
            </Table.Tr>
          </Table.Tbody>
        )}
      </Table>
      <DragOverlay>
        {activeGroup || activeCategory ? (
          <Paper withBorder shadow="md" radius="sm" p="xs">
            <Group gap="xs" wrap="nowrap">
              <IconGripVertical size={16} />
              <Text size="sm" fw={activeGroup ? 700 : 400} truncate>
                {activeGroup ? activeGroup.name : activeCategory && categoryLabel(activeCategory)}
              </Text>
            </Group>
          </Paper>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
