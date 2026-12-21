import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
/** Payee and category rules for imported transactions (docs/domain/data-model.md#rules). */

import { categoryLabel } from "@budget-budget/core";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Group,
  Modal,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconPencil, IconPlayerPlay, IconPlus, IconTrash } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { useCurrency } from "../../budget-settings.ts";
import { DragHandle, useDragAccessibility, useDragSensors, useSortableItem } from "../../dnd.tsx";
import { useFormat } from "../../i18n/format.ts";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { ApplyPanel } from "./apply-panel.tsx";
import { type RuleRow, rulesQuery, useRuleMutations } from "./queries.ts";
import { RuleDialog } from "./rule-dialog.tsx";

export function RulesPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const currency = useCurrency();
  const canEdit = budget?.role !== "viewer";
  const rules = useQuery(rulesQuery(workspaceId));
  const mutations = useRuleMutations(workspaceId);
  // `null`: closed, `"new"`: adding, a rule: editing it.
  const [dialog, setDialog] = useState<RuleRow | "new" | null>(null);
  const [deleting, setDeleting] = useState<RuleRow | null>(null);
  // `"all"`: apply all rules, a rule: apply that one to existing transactions.
  const [applying, setApplying] = useState<RuleRow | "all" | null>(null);

  const rows = rules.data?.rules ?? [];

  return (
    <Stack gap="lg" maw={900}>
      <Group justify="space-between" align="flex-start">
        <Stack gap={4}>
          <Title order={2}>{t("payeeRules.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("payeeRules.intro")}
          </Text>
        </Stack>
        {canEdit && (
          <Group gap="xs" wrap="nowrap">
            {rows.length > 0 && (
              <Button
                variant="subtle"
                leftSection={<IconPlayerPlay size={16} />}
                onClick={() => setApplying("all")}
              >
                {t("payeeRules.applyAll")}
              </Button>
            )}
            <Button leftSection={<IconPlus size={16} />} onClick={() => setDialog("new")}>
              {t("payeeRules.add")}
            </Button>
          </Group>
        )}
      </Group>

      {rules.isPending ? (
        <Skeleton height={64} />
      ) : rules.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("payeeRules.loadFailed")}
        </Alert>
      ) : rows.length === 0 ? (
        <Text c="dimmed">{t("payeeRules.empty")}</Text>
      ) : (
        <SortableRules
          rows={rows}
          canEdit={canEdit}
          currency={currency}
          onReorder={mutations.reorder}
          onEdit={setDialog}
          onApply={setApplying}
          onDelete={setDeleting}
        />
      )}

      <TryRules workspaceId={workspaceId} currency={currency} rules={rows} />

      {dialog !== null && (
        <RuleDialog
          key={dialog === "new" ? "new" : dialog.id}
          workspaceId={workspaceId}
          currency={currency}
          rule={dialog === "new" ? undefined : dialog}
          onClose={() => setDialog(null)}
        />
      )}
      <Modal
        opened={applying !== null}
        onClose={() => setApplying(null)}
        title={applying === "all" ? t("payeeRules.applyAll") : t("payeeRules.applyNow")}
        size="lg"
      >
        {applying !== null && (
          <ApplyPanel
            key={applying === "all" ? "all" : applying.id}
            workspaceId={workspaceId}
            currency={currency}
            ruleId={applying === "all" ? null : applying.id}
            onClose={() => setApplying(null)}
          />
        )}
      </Modal>
      <Modal
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t("payeeRules.deleteTitle")}
      >
        <Stack>
          <Text size="sm">{t("payeeRules.deleteBody")}</Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setDeleting(null)}>
              {t("payeeRules.cancel")}
            </Button>
            <Button
              color="danger"
              loading={mutations.remove.isPending}
              onClick={async () => {
                if (!deleting) return;
                try {
                  await mutations.remove.mutateAsync(deleting.id);
                } catch {
                  // A rule someone else already removed is gone either way; the list reloads.
                }
                setDeleting(null);
              }}
            >
              {t("payeeRules.delete")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

/** The rule as a sentence: "Wenn Empfänger enthält „rewe“ → Empfänger „REWE“, Kategorie „Essen“". */
function useRuleSentence(currency: string) {
  const { t } = useTranslation();
  const { money } = useFormat();
  return (rule: RuleRow) => {
    const condition = t("payeeRules.condition", {
      field: t(`payeeRules.fields.${rule.field}`),
      operator: t(`payeeRules.operators.${rule.operator}`),
      value: rule.value,
    });
    const amount =
      rule.amount === null
        ? ""
        : t("payeeRules.conditionAmount", { amount: money(rule.amount, currency) });
    const actions = [
      rule.setPayeeName && t("payeeRules.actionPayee", { name: rule.setPayeeName }),
      rule.setTransferAccountId &&
        t("payeeRules.actionTransfer", {
          name: rule.setTransferAccountName ?? t("payeeRules.unknownAccount"),
        }),
      rule.setCategoryId &&
        t("payeeRules.actionCategory", {
          name: rule.setCategoryName
            ? categoryLabel({ name: rule.setCategoryName, icon: rule.setCategoryIcon })
            : t("payeeRules.unknownCategory"),
        }),
    ].filter(Boolean);
    return `${condition}${amount} → ${actions.join(", ")}`;
  };
}

function SortableRules({
  rows,
  canEdit,
  currency,
  onReorder,
  onEdit,
  onApply,
  onDelete,
}: {
  rows: RuleRow[];
  canEdit: boolean;
  currency: string;
  onReorder: (ids: string[]) => void;
  onEdit: (rule: RuleRow) => void;
  onApply: (rule: RuleRow) => void;
  onDelete: (rule: RuleRow) => void;
}) {
  const { t } = useTranslation();
  const sentence = useRuleSentence(currency);
  const sensors = useDragSensors();
  const ids = rows.map((r) => r.id);
  const accessibility = useDragAccessibility((id) => {
    const index = ids.indexOf(String(id));
    const rule = rows[index];
    return rule ? { name: sentence(rule), position: index + 1, count: rows.length } : null;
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
        <Stack gap="xs" role="list">
          {rows.map((rule, index) => (
            <SortableRule key={rule.id} rule={rule} canEdit={canEdit}>
              {(handle) => (
                <>
                  {handle}
                  <Text size="sm" c="dimmed" w={24} ta="right" style={{ flexShrink: 0 }}>
                    {index + 1}
                  </Text>
                  <Text size="sm" style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                    {sentence(rule)}
                  </Text>
                  {canEdit && (
                    <Group gap={2} wrap="nowrap">
                      <ActionIcon
                        variant="subtle"
                        aria-label={t("payeeRules.applyNow")}
                        title={t("payeeRules.applyNow")}
                        onClick={() => onApply(rule)}
                      >
                        <IconPlayerPlay size={16} />
                      </ActionIcon>
                      <ActionIcon
                        variant="subtle"
                        aria-label={t("payeeRules.edit")}
                        onClick={() => onEdit(rule)}
                      >
                        <IconPencil size={16} />
                      </ActionIcon>
                      <ActionIcon
                        variant="subtle"
                        aria-label={t("payeeRules.delete")}
                        onClick={() => onDelete(rule)}
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    </Group>
                  )}
                </>
              )}
            </SortableRule>
          ))}
        </Stack>
      </SortableContext>
    </DndContext>
  );
}

function SortableRule({
  rule,
  canEdit,
  children,
}: {
  rule: RuleRow;
  canEdit: boolean;
  children: (handle: React.ReactNode) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const sortable = useSortableItem(rule.id, "rule", !canEdit);
  return (
    <Card
      withBorder
      padding="xs"
      role="listitem"
      ref={sortable.ref}
      style={sortable.style}
      bg="var(--mantine-color-body)"
    >
      <Group gap="xs" wrap="nowrap">
        {children(
          canEdit ? (
            <DragHandle handle={sortable.handle} label={t("dnd.handle", { name: rule.value })} />
          ) : null,
        )}
      </Group>
    </Card>
  );
}

/** "Testen": which rules would apply to a transaction as the bank sends it. */
function TryRules({
  workspaceId,
  currency,
  rules,
}: {
  workspaceId: string;
  currency: string;
  rules: RuleRow[];
}) {
  const { t } = useTranslation();
  const { parseMoney } = useFormat();
  const sentence = useRuleSentence(currency);
  const { test } = useRuleMutations(workspaceId);
  const [payee, setPayee] = useState("");
  const [memo, setMemo] = useState("");
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let parsed = 0;
    if (amount.trim() !== "") {
      try {
        parsed = parseMoney(amount, currency);
      } catch {
        setAmountError(t("payeeRules.errors.amountInvalid"));
        return;
      }
    }
    setAmountError(null);
    test.mutate({ payee, memo, amount: parsed });
  };

  const result = test.data;
  const applied = result?.appliedRuleIds.flatMap((id) => rules.find((r) => r.id === id) ?? []);

  return (
    <Card withBorder padding="md">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <Stack gap={2}>
            <Title order={3} size="h4">
              {t("payeeRules.testTitle")}
            </Title>
            <Text size="sm" c="dimmed">
              {t("payeeRules.testIntro")}
            </Text>
          </Stack>
          <Group align="flex-start" grow>
            <TextInput
              label={t("payeeRules.testPayee")}
              autoComplete="off"
              value={payee}
              onChange={(e) => setPayee(e.currentTarget.value)}
            />
            <TextInput
              label={t("payeeRules.testMemo")}
              autoComplete="off"
              value={memo}
              onChange={(e) => setMemo(e.currentTarget.value)}
            />
            <AmountInput
              label={t("payeeRules.testAmount")}
              currency={currency}
              value={amount}
              error={amountError}
              onValueChange={setAmount}
            />
          </Group>
          <Group>
            <Button type="submit" variant="light" loading={test.isPending}>
              {t("payeeRules.test")}
            </Button>
          </Group>
          {test.isError && (
            <Alert icon={<IconAlertTriangle size={18} />} color="danger">
              {t("payeeRules.failed")}
            </Alert>
          )}
          {result && applied && (
            <Alert
              icon={applied.length ? <IconCheck size={18} /> : undefined}
              color={applied.length > 0 ? "success" : "gray"}
              aria-live="polite"
            >
              {applied.length === 0 ? (
                <Text size="sm">{t("payeeRules.testNone")}</Text>
              ) : (
                <Stack gap={4}>
                  <Text size="sm">
                    {t("payeeRules.testResult", {
                      payee: result.transferAccountId
                        ? t("transactions.transferOption", {
                            account: result.transferAccountName ?? t("payeeRules.unknownAccount"),
                          })
                        : (result.payeeName ?? t("payeeRules.testUnchanged")),
                      category: result.categoryName ?? t("payeeRules.testRemembered"),
                    })}
                  </Text>
                  {applied.map((rule) => (
                    <Text key={rule.id} size="xs" c="dimmed">
                      {sentence(rule)}
                    </Text>
                  ))}
                </Stack>
              )}
            </Alert>
          )}
        </Stack>
      </form>
    </Card>
  );
}
