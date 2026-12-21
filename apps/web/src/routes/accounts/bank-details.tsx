import {
  ActionIcon,
  CopyButton,
  Group,
  Loader,
  Popover,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconAlertTriangle, IconBuildingBank, IconCheck, IconCopy } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** `GET …/transactions/:id/bank-details` (apps/server/src/bank/details-routes.ts). */
interface BankDetailsResponse {
  purpose: string | null;
  details: Record<string, string>;
  extra: string[];
  counterparty: { name: string | null; iban: string | null };
  original: string | null;
}

/** Display order of the parsed fields; the keys match `RemittanceField` on the server. */
const FIELDS = [
  "endToEndReference",
  "mandateReference",
  "creditorId",
  "customerReference",
  "debtorId",
  "originator",
  "beneficiary",
  "originalAmount",
  "compensationAmount",
  "iban",
  "bic",
] as const;

function Field({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Group gap={4} wrap="nowrap" align="flex-start">
        <Text size="sm" style={{ overflowWrap: "anywhere", flex: 1 }}>
          {value}
        </Text>
        <CopyButton value={value} timeout={1500}>
          {({ copied, copy }) => (
            <Tooltip label={copied ? t("bankDetails.copied") : t("bankDetails.copy")}>
              <ActionIcon
                variant="subtle"
                color={copied ? "success" : "gray"}
                size="sm"
                onClick={copy}
                aria-label={t("bankDetails.copy")}
              >
                {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              </ActionIcon>
            </Tooltip>
          )}
        </CopyButton>
      </Group>
    </div>
  );
}

/**
 * The bank icon of an imported row: opens what the bank sent — purpose, mandate and creditor
 * references, IBAN, original text — loaded on first open.
 */
export function BankDetails({
  workspaceId,
  transactionId,
}: {
  workspaceId: string;
  transactionId: string;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const query = useQuery({
    queryKey: ["workspaces", workspaceId, "bank-details", transactionId],
    enabled: opened,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const res = await fetch(
        `/api/workspaces/${workspaceId}/transactions/${transactionId}/bank-details`,
      );
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as BankDetailsResponse;
    },
  });
  const data = query.data;

  const fields: { label: string; value: string }[] = [];
  if (data) {
    if (data.purpose) fields.push({ label: t("bankDetails.purpose"), value: data.purpose });
    if (data.counterparty.name) {
      fields.push({ label: t("bankDetails.counterparty"), value: data.counterparty.name });
    }
    for (const key of FIELDS) {
      const value = data.details[key];
      if (value) fields.push({ label: t(`bankDetails.fields.${key}`), value });
    }
    if (data.extra.length > 0) {
      fields.push({ label: t("bankDetails.extra"), value: data.extra.join(" · ") });
    }
    if (data.original) fields.push({ label: t("bankDetails.original"), value: data.original });
  }

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      width={360}
      position="bottom-start"
      withArrow
      shadow="md"
    >
      <Popover.Target>
        <Tooltip label={t("approval.imported")} disabled={opened}>
          <ActionIcon
            variant="subtle"
            size="xs"
            mr={4}
            style={{ verticalAlign: "middle" }}
            aria-label={t("bankDetails.show")}
            onClick={(event) => {
              event.stopPropagation();
              setOpened((o) => !o);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <IconBuildingBank size={14} />
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown onClick={(event) => event.stopPropagation()}>
        <Text fw={600} size="sm" mb="xs">
          {t("bankDetails.title")}
        </Text>
        {query.isPending && <Loader size="sm" />}
        {query.isError && (
          <Text size="sm">
            <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" />{" "}
            {t("bankDetails.failed")}
          </Text>
        )}
        {data && fields.length === 0 && (
          <Text size="sm" c="dimmed">
            {t("bankDetails.empty")}
          </Text>
        )}
        {data && fields.length > 0 && (
          <ScrollArea.Autosize mah={360}>
            <Stack gap="xs">
              {fields.map((field) => (
                <Field key={field.label} {...field} />
              ))}
            </Stack>
          </ScrollArea.Autosize>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}
