import { Anchor, AppShell, Group, Title } from "@mantine/core";
import { IconSettings } from "@tabler/icons-react";
import { createRootRoute, createRoute, createRouter, Link, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { LanguageMenu } from "./language-menu.tsx";
import { HomePage } from "./routes/home.tsx";
import { SystemPage } from "./routes/system.tsx";

function RootLayout() {
  const { t } = useTranslation();
  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Anchor component={Link} to="/" underline="never" c="inherit">
            <Title order={4}>{t("common.appName")}</Title>
          </Anchor>
          <Group gap="sm">
            <LanguageMenu />
            <Anchor component={Link} to="/admin/system" c="dimmed" aria-label={t("nav.system")}>
              <IconSettings size={20} stroke={1.5} />
            </Anchor>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}

const rootRoute = createRootRoute({ component: RootLayout });

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage });
const systemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/system",
  component: SystemPage,
});

export const router = createRouter({ routeTree: rootRoute.addChildren([homeRoute, systemRoute]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
