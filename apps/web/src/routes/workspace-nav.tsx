/** The navigation of a workspace (sidebar, a drawer on phones): the app's screens, then management. */
import { Box, Divider, NavLink, Stack, Text, Title } from "@mantine/core";
import { IconHome, IconSettings, IconUsers } from "@tabler/icons-react";
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSinglePerson } from "../session.ts";

type Section = "members" | "settings";

export function WorkspaceNav({ workspaceId, name }: { workspaceId: string; name: string }) {
  const { t } = useTranslation();
  const singlePerson = useSinglePerson();
  // Subscribes to navigation; reading `router.state` directly wouldn't re-render the links.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const base = `/workspaces/${workspaceId}`;
  const overviewActive = pathname === base || pathname === `${base}/`;
  const isActive = (path: string) => pathname === `${base}/${path}`;

  const link = (
    label: string,
    icon: ReactNode,
    to: "/workspaces/$workspaceId" | `/workspaces/$workspaceId/${Section}`,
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
      {link(t("workspace.overview"), icon(IconHome), "/workspaces/$workspaceId", overviewActive)}
      <Divider my="xs" />
      <Box>
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" px="sm" mb={2}>
          {t("workspace.manage")}
        </Text>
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
