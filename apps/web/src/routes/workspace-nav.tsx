/** The navigation of a workspace (sidebar, a drawer on phones): budget, reports, accounts, the rest. */
import { Box, Divider, NavLink, Stack, Text, Title } from "@mantine/core";
import {
  IconBuildingBank,
  IconCalendarRepeat,
  IconChartBar,
  IconFilter,
  IconPigMoney,
  IconSettings,
  IconTags,
  IconUsers,
} from "@tabler/icons-react";
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../budget-settings.ts";
import { useSinglePerson } from "../session.ts";
import { AccountsNav } from "./accounts/accounts-nav.tsx";
import { useCurrentWorkspace } from "./workspaces.tsx";

type Section = "bank" | "scheduled" | "rules" | "tags" | "members" | "settings";

export function WorkspaceNav({
  workspaceId,
  name,
  alwaysOpenAccounts = false,
}: {
  workspaceId: string;
  name: string;
  alwaysOpenAccounts?: boolean;
}) {
  const { t } = useTranslation();
  const singlePerson = useSinglePerson();
  const currency = useCurrency();
  const canEdit = useCurrentWorkspace()?.role !== "viewer";
  // Subscribes to navigation; reading `router.state` directly wouldn't re-render the links.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const base = `/workspaces/${workspaceId}`;
  const overviewActive = pathname === base || pathname === `${base}/`;
  const isActive = (path: string) => pathname === `${base}/${path}`;

  const link = (
    label: string,
    icon: ReactNode,
    to: "/workspaces/$workspaceId" | `/workspaces/$workspaceId/${Section | "reports"}`,
    active: boolean,
  ) => (
    <NavLink
      renderRoot={(props) => (
        <Link to={to} params={{ workspaceId }} activeOptions={{ exact: true }} {...props} />
      )}
      label={label}
      leftSection={icon}
      active={active}
      style={{ borderRadius: "var(--mantine-radius-sm)" }}
    />
  );
  const icon = (Icon: typeof IconSettings) => <Icon size={18} stroke={1.5} />;

  return (
    <Stack gap="xs" p="xs" component="nav" aria-label={name}>
      <Title order={4} px="sm" mb={4} lineClamp={2}>
        {name}
      </Title>
      {link(
        t("workspace.overview"),
        icon(IconPigMoney),
        "/workspaces/$workspaceId",
        overviewActive,
      )}
      {link(
        t("workspace.reports"),
        icon(IconChartBar),
        "/workspaces/$workspaceId/reports",
        isActive("reports"),
      )}
      <AccountsNav
        workspaceId={workspaceId}
        currency={currency}
        canEdit={canEdit}
        alwaysOpen={alwaysOpenAccounts}
      />
      <Divider my="xs" />
      <Box>
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" px="sm" mb={2}>
          {t("workspace.manage")}
        </Text>
        {link(
          t("workspace.scheduled"),
          icon(IconCalendarRepeat),
          "/workspaces/$workspaceId/scheduled",
          isActive("scheduled"),
        )}
        {link(
          t("workspace.bank"),
          icon(IconBuildingBank),
          "/workspaces/$workspaceId/bank",
          isActive("bank"),
        )}
        {link(
          t("workspace.rules"),
          icon(IconFilter),
          "/workspaces/$workspaceId/rules",
          isActive("rules"),
        )}
        {link(
          t("workspace.tags"),
          icon(IconTags),
          "/workspaces/$workspaceId/tags",
          isActive("tags"),
        )}
        {!singlePerson &&
          link(
            t("workspace.members"),
            icon(IconUsers),
            "/workspaces/$workspaceId/members",
            isActive("members"),
          )}
        {link(
          t("workspace.settings"),
          icon(IconSettings),
          "/workspaces/$workspaceId/settings",
          isActive("settings"),
        )}
      </Box>
    </Stack>
  );
}
