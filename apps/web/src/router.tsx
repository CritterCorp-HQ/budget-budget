import { Anchor, AppShell, Group, Title } from "@mantine/core";
import { IconSettings } from "@tabler/icons-react";
import { createRootRoute, createRoute, createRouter, Link, Outlet } from "@tanstack/react-router";
import { HomePage } from "./routes/home.tsx";
import { SystemPage } from "./routes/system.tsx";

const rootRoute = createRootRoute({
  component: () => (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Anchor component={Link} to="/" underline="never" c="inherit">
            <Title order={4}>Budget Budget</Title>
          </Anchor>
          <Anchor component={Link} to="/admin/system" c="dimmed" aria-label="System">
            <IconSettings size={20} stroke={1.5} />
          </Anchor>
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <Outlet />
      </AppShell.Main>
    </AppShell>
  ),
});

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
