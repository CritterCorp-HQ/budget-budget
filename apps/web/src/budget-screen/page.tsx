import { addMonths, type MonthKey } from "@budget-budget/core";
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
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconChevronLeft,
  IconChevronRight,
  IconDots,
  IconInfoCircle,
  IconPlus,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { useBudgetId, useCurrentBudget } from "../routes/budgets.tsx";
import { AssignedInput } from "./assigned-input.tsx";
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
import { DeleteCategoryDialog, DeleteGroupDialog, InlineName, MoveForm } from "./dialogs.tsx";

type Actions = ReturnType<typeof useBudgetActions>;
type Editing = { kind: "group" | "category"; id: string } | null;
type Adding = { kind: "group" } | { kind: "category"; groupId: string } | null;

/** The budget screen: the home screen of the app (docs/vision.md, principle 2). */
export function BudgetOverviewPage() {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const budgetId = useBudgetId();
  const budget = useCurrentBudget();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { month?: string };
  const today = currentMonth();
  const month = parseMonthParam(search.month) ?? today;
  const goTo = (next: MonthKey) =>
    navigate({
      to: "/budgets/$budgetId",
      params: { budgetId },
      search: next === today ? {} : { month: next },
    });

  const categories = useQuery(categoriesQuery(budgetId));
  const data = useQuery({ ...monthQuery(budgetId, month), placeholderData: (prev) => prev });
  const actions = useBudgetActions(budgetId, month);
  const [showHidden, setShowHidden] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [deletingCategory, setDeletingCategory] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [deletingGroup, setDeletingGroup] = useState<{ id: string; name: string } | null>(null);

  if (!budget) return null;
  const currency = budget.currency;
  const canEdit = budget.role !== "viewer";
  const money = (amount: number) => format.money(amount, currency);
  const list = categories.data;
  const summary = data.data;

  if (categories.isError || data.isError) {
    return <Alert color="red">{t("budgetScreen.loadFailed")}</Alert>;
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
  const visibleGroups = list.groups.filter((g) => showHidden || !g.hidden);
  const hasHidden = list.groups.some((g) => g.hidden || g.categories.some((c) => c.hidden));

  return (
    <Stack gap="md">
      <Group justify="space-between" align="center" wrap="wrap">
        <Group gap="xs" wrap="nowrap">
          <ActionIcon
            variant="default"
            aria-label={t("budgetScreen.prevMonth")}
            onClick={() => goTo(addMonths(month, -1))}
          >
            <IconChevronLeft size={18} />
          </ActionIcon>
          <Title order={3} miw={170} ta="center">
            {format.month(month)}
          </Title>
          <ActionIcon
            variant="default"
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
        {hasHidden && (
          <Switch
            size="sm"
            label={t("budgetScreen.showHidden")}
            checked={showHidden}
            onChange={(e) => setShowHidden(e.currentTarget.checked)}
          />
        )}
      </Group>

      <Paper withBorder p="md" radius="md" data-testid="ready-to-assign">
        <Group justify="space-between" align="center" wrap="wrap">
          <div>
            <Text size="sm" c="dimmed">
              {t("budgetScreen.readyToAssign")}
            </Text>
            <Text fz={32} fw={700} lh={1.1} c={ready < 0 ? "red" : "teal"}>
              {money(ready)}
            </Text>
          </div>
          <Text size="sm" c={ready < 0 ? "red" : "dimmed"} maw={320}>
            {ready < 0
              ? t("budgetScreen.readyNegative")
              : ready === 0
                ? t("budgetScreen.readyZero")
                : t("budgetScreen.readyPositive")}
          </Text>
        </Group>
      </Paper>

      {actions.error && (
        <Alert color="red" withCloseButton onClose={actions.clearError}>
          {t("budgetScreen.actionFailed")}
        </Alert>
      )}
      {overspentCount > 0 && (
        <Alert color="red" icon={<IconAlertTriangle size={16} />}>
          {t("budgetScreen.overspent", { count: overspentCount, amount: money(summary.overspent) })}
        </Alert>
      )}
      {summary.uncategorized.count > 0 && (
        <Alert color="yellow" icon={<IconInfoCircle size={16} />}>
          {t("budgetScreen.uncategorized", {
            count: summary.uncategorized.count,
            amount: money(summary.uncategorized.sum),
          })}{" "}
          <Anchor
            renderRoot={(props) => (
              <Link
                to="/budgets/$budgetId/accounts"
                params={{ budgetId }}
                search={{ review: true }}
                {...props}
              />
            )}
          >
            {t("transactions.toReview")}
          </Anchor>
        </Alert>
      )}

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
                <Button variant="default" onClick={() => setAdding({ kind: "group" })}>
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
        <Table.ScrollContainer minWidth={380}>
          <Table verticalSpacing={6} highlightOnHover={false} stickyHeader>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("budgetScreen.category")}</Table.Th>
                <Table.Th ta="right">{t("budgetScreen.assigned")}</Table.Th>
                <Table.Th ta="right" visibleFrom="sm">
                  {t("budgetScreen.activity")}
                </Table.Th>
                <Table.Th ta="right">{t("budgetScreen.available")}</Table.Th>
                <Table.Th w={36} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {visibleGroups.map((group) => (
                <GroupRows
                  key={group.id}
                  group={group}
                  groups={list.groups}
                  list={list}
                  summary={summary}
                  currency={currency}
                  canEdit={canEdit}
                  showHidden={showHidden}
                  actions={actions}
                  editing={editing}
                  setEditing={setEditing}
                  adding={adding}
                  setAdding={setAdding}
                  askDeleteCategory={setDeletingCategory}
                  askDeleteGroup={setDeletingGroup}
                />
              ))}
              {adding?.kind === "group" && (
                <Table.Tr>
                  <Table.Td colSpan={5}>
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
              )}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {canEdit && list.groups.length > 0 && adding?.kind !== "group" && (
        <Group>
          <Button
            variant="subtle"
            size="xs"
            leftSection={<IconPlus size={14} />}
            onClick={() => setAdding({ kind: "group" })}
          >
            {t("categories.addGroup")}
          </Button>
        </Group>
      )}

      <DeleteCategoryDialog
        category={deletingCategory}
        list={list}
        onDelete={actions.deleteCategory}
        onClose={() => setDeletingCategory(null)}
      />
      <DeleteGroupDialog
        group={deletingGroup}
        onDelete={actions.deleteGroup}
        onClose={() => setDeletingGroup(null)}
      />
    </Stack>
  );
}

/** Colors an amount: overspent red and bold, a positive balance teal. */
function Amount({ value, money, signal }: { value: number; money: string; signal?: boolean }) {
  const negative = value < 0;
  return (
    <Text
      component="span"
      size="sm"
      {...(negative && signal && { fw: 700 })}
      {...(signal && negative && { c: "red" })}
      {...(signal && value > 0 && { c: "teal" })}
      style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
    >
      {money}
    </Text>
  );
}

function RowMenu({ label, children }: { label: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        {/* Not a tab stop: Tab should flow through the assigned fields. */}
        <ActionIcon
          variant="subtle"
          color="gray"
          tabIndex={-1}
          aria-label={t("categories.actions", { name: label })}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{children}</Menu.Dropdown>
    </Menu>
  );
}

/** `ids` with the element at `index` swapped with its neighbour, or null at the edge. */
function swapped(ids: string[], index: number, by: -1 | 1) {
  const other = index + by;
  const a = ids[index];
  const b = ids[other];
  if (a === undefined || b === undefined) return null;
  const next = [...ids];
  next[index] = b;
  next[other] = a;
  return next;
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
  editing,
  setEditing,
  adding,
  setAdding,
  askDeleteCategory,
  askDeleteGroup,
}: {
  group: CategoryGroup;
  groups: CategoryGroup[];
  list: CategoryList;
  summary: MonthData;
  currency: string;
  canEdit: boolean;
  showHidden: boolean;
  actions: Actions;
  editing: Editing;
  setEditing: (e: Editing) => void;
  adding: Adding;
  setAdding: (a: Adding) => void;
  askDeleteCategory: (c: { id: string; name: string }) => void;
  askDeleteGroup: (g: { id: string; name: string }) => void;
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
  const groupIndex = groups.findIndex((g) => g.id === group.id);
  const groupIds = groups.map((g) => g.id);
  const categoryIds = group.categories.map((c) => c.id);
  const otherGroups = groups.filter((g) => g.id !== group.id);

  return (
    <>
      <Table.Tr bg="var(--mantine-color-default-hover)" opacity={group.hidden ? 0.6 : 1}>
        <Table.Td>
          {editing?.kind === "group" && editing.id === group.id ? (
            <InlineName
              initial={group.name}
              label={t("categories.groupName")}
              onSubmit={(name) => {
                actions.renameGroup(group.id, name);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <Text fw={700} size="sm">
              {group.name}
            </Text>
          )}
        </Table.Td>
        <Table.Td ta="right">
          <Text size="sm" fw={600} component="span">
            {money(totals.assigned)}
          </Text>
        </Table.Td>
        <Table.Td ta="right" visibleFrom="sm">
          <Text size="sm" fw={600} component="span">
            {money(totals.activity)}
          </Text>
        </Table.Td>
        <Table.Td ta="right">
          <Amount value={totals.available} money={money(totals.available)} signal />
        </Table.Td>
        <Table.Td>
          {canEdit && (
            <RowMenu label={group.name}>
              <Menu.Item
                leftSection={<IconPlus size={14} />}
                onClick={() => setAdding({ kind: "category", groupId: group.id })}
              >
                {t("categories.addCategory")}
              </Menu.Item>
              <Menu.Item onClick={() => setEditing({ kind: "group", id: group.id })}>
                {t("categories.rename")}
              </Menu.Item>
              <Menu.Item onClick={() => actions.hideGroup(group.id, !group.hidden)}>
                {group.hidden ? t("categories.unhide") : t("categories.hide")}
              </Menu.Item>
              <Menu.Item
                disabled={groupIndex === 0}
                onClick={() => {
                  const next = swapped(groupIds, groupIndex, -1);
                  if (next) actions.orderGroups(next);
                }}
              >
                {t("categories.moveUp")}
              </Menu.Item>
              <Menu.Item
                disabled={groupIndex === groups.length - 1}
                onClick={() => {
                  const next = swapped(groupIds, groupIndex, 1);
                  if (next) actions.orderGroups(next);
                }}
              >
                {t("categories.moveDown")}
              </Menu.Item>
              <Tooltip
                label={t("categories.groupNotEmpty")}
                disabled={group.categories.length === 0}
                position="left"
              >
                <Box>
                  <Menu.Item
                    color="red"
                    disabled={group.categories.length > 0}
                    onClick={() => askDeleteGroup({ id: group.id, name: group.name })}
                  >
                    {t("categories.delete")}
                  </Menu.Item>
                </Box>
              </Tooltip>
            </RowMenu>
          )}
        </Table.Td>
      </Table.Tr>

      {group.categories
        .filter((c) => showHidden || !c.hidden)
        .map((category) => {
          const row = summary.categories[category.id] ?? { assigned: 0, activity: 0, available: 0 };
          const index = categoryIds.indexOf(category.id);
          return (
            <Table.Tr key={category.id} opacity={category.hidden || group.hidden ? 0.6 : 1}>
              <Table.Td pl="lg">
                {editing?.kind === "category" && editing.id === category.id ? (
                  <InlineName
                    initial={category.name}
                    label={t("categories.categoryName")}
                    onSubmit={(name) => {
                      actions.renameCategory(category.id, name);
                      setEditing(null);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <Text size="sm">{category.name}</Text>
                )}
              </Table.Td>
              <Table.Td ta="right">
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
              <Table.Td ta="right" visibleFrom="sm">
                <Amount value={row.activity} money={money(row.activity)} />
              </Table.Td>
              <Table.Td ta="right">
                {canEdit ? (
                  <Popover
                    opened={moveFor === category.id}
                    onChange={(open) => setMoveFor(open ? category.id : null)}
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
                        <Amount value={row.available} money={money(row.available)} signal />
                      </Anchor>
                    </Popover.Target>
                    <Popover.Dropdown>
                      <MoveForm
                        categoryId={category.id}
                        name={category.name}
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
                  <Amount value={row.available} money={money(row.available)} signal />
                )}
              </Table.Td>
              <Table.Td>
                {canEdit && (
                  <RowMenu label={category.name}>
                    <Menu.Item onClick={() => setEditing({ kind: "category", id: category.id })}>
                      {t("categories.rename")}
                    </Menu.Item>
                    <Menu.Item onClick={() => actions.hideCategory(category.id, !category.hidden)}>
                      {category.hidden ? t("categories.unhide") : t("categories.hide")}
                    </Menu.Item>
                    <Menu.Item
                      disabled={index === 0}
                      onClick={() => {
                        const next = swapped(categoryIds, index, -1);
                        if (next) actions.orderCategories(group.id, next);
                      }}
                    >
                      {t("categories.moveUp")}
                    </Menu.Item>
                    <Menu.Item
                      disabled={index === categoryIds.length - 1}
                      onClick={() => {
                        const next = swapped(categoryIds, index, 1);
                        if (next) actions.orderCategories(group.id, next);
                      }}
                    >
                      {t("categories.moveDown")}
                    </Menu.Item>
                    {otherGroups.length > 0 && (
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
                    <Menu.Item
                      color="red"
                      onClick={() => askDeleteCategory({ id: category.id, name: category.name })}
                    >
                      {t("categories.delete")}
                    </Menu.Item>
                  </RowMenu>
                )}
              </Table.Td>
            </Table.Tr>
          );
        })}

      {adding?.kind === "category" && adding.groupId === group.id && (
        <Table.Tr>
          <Table.Td colSpan={5} pl="lg">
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
    </>
  );
}
