import { suggestRule } from "@budget-budget/core";
import { ActionIcon, Loader, Tooltip } from "@mantine/core";
import { IconWand } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import type { TransactionRow } from "../accounts/queries.ts";
import { useCurrentWorkspace } from "../workspaces.tsx";
import { RuleDialog, type RuleDraft } from "./rule-dialog.tsx";

/** `GET …/transactions/:id/bank-details` (only the parts a rule needs). */
interface BankDetailsResponse {
  purpose: string | null;
  details: Record<string, string>;
  counterparty: { name: string | null };
  original: string | null;
}

/**
 * "Regel erstellen" for a register row: opens the rule dialog prefilled with a condition that
 * matches the transaction (docs/domain/data-model.md#rules). Imported rows look at what the bank
 * sent; hand-entered ones at their own payee and memo (the rule then only affects future imports).
 */
export function RuleFromTransaction({
  workspaceId,
  row,
}: {
  workspaceId: string;
  row: TransactionRow;
}) {
  const { t } = useTranslation();
  const currency = useCurrency();
  const [opened, setOpened] = useState(false);
  const bank = useQuery({
    queryKey: ["workspaces", workspaceId, "bank-details", row.id],
    enabled: opened && row.imported,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const res = await fetch(`/api/workspaces/${workspaceId}/transactions/${row.id}/bank-details`);
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as BankDetailsResponse;
    },
  });
  const ready = opened && (!row.imported || bank.isSuccess || bank.isError);

  const draft = (): RuleDraft => {
    const details = bank.data;
    const suggestion = suggestRule({
      imported: row.imported,
      bankPayee: details?.counterparty.name ?? null,
      creditorId: details?.details.creditorId ?? null,
      purpose: details?.purpose ?? null,
      remittance: details?.original ?? null,
      payeeName: row.payeeName,
      memo: row.memo,
      categoryId: row.categoryId,
    });
    return {
      field: suggestion.field,
      operator: suggestion.operator,
      value: suggestion.value,
      payee: suggestion.setPayeeName ?? "",
      categoryId: suggestion.setCategoryId,
      amount: row.amount,
      hint: row.imported ? undefined : t("payeeRules.fromManualHint"),
    };
  };

  return (
    // The row opens its edit form on click; the dialog is rendered inside it (portal).
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops events from reaching the row
    <span
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Tooltip label={t("payeeRules.fromTransaction")}>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="xs"
          mr={4}
          style={{ verticalAlign: "middle" }}
          aria-label={t("payeeRules.fromTransaction")}
          onClick={() => setOpened(true)}
        >
          {opened && !ready ? <Loader size={12} /> : <IconWand size={14} />}
        </ActionIcon>
      </Tooltip>
      {ready && (
        <RuleDialog
          workspaceId={workspaceId}
          currency={currency}
          draft={draft()}
          onClose={() => setOpened(false)}
        />
      )}
    </span>
  );
}
