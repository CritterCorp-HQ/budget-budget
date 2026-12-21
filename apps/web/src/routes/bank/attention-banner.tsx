import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { bankAttentionQuery, useReauthorize } from "./queries.ts";

/** Budget screen banner: bank access expires within 14 days or has expired. */
export function BankAttentionBanner() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const attention = useQuery(bankAttentionQuery(workspaceId));
  const reauthorize = useReauthorize(workspaceId);
  const items = attention.data?.connections ?? [];
  if (items.length === 0) return null;
  const canRenew = budget?.role === "owner" || budget?.role === "editor";

  return (
    <Stack gap="xs">
      {items.map((item) => {
        const expired = item.status !== "active";
        return (
          <Alert
            key={item.id}
            color={expired ? "danger" : "warning"}
            icon={<IconAlertTriangle size={18} />}
          >
            <Group justify="space-between" wrap="wrap">
              <Text size="sm">
                {expired
                  ? t("bankConnections.banner.expired", { bank: item.aspspName })
                  : t("bankConnections.banner.expiring", {
                      bank: item.aspspName,
                      count: item.daysRemaining ?? 0,
                    })}
              </Text>
              {canRenew && (
                <Button
                  size="compact-sm"
                  color={expired ? "danger" : "warning"}
                  loading={reauthorize.isPending}
                  onClick={() => reauthorize.mutate(item.id)}
                >
                  {t("bankConnections.renew")}
                </Button>
              )}
            </Group>
          </Alert>
        );
      })}
    </Stack>
  );
}
