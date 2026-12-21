import {
  ActionIcon,
  Anchor,
  AppShell,
  Box,
  Burger,
  Container,
  Drawer,
  Group,
  Image,
  Indicator,
  Menu,
  Paper,
  Title,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  IconCheck,
  IconChevronRight,
  IconLayoutList,
  IconLogout,
  IconPlus,
  IconSettings,
  IconShieldLock,
  IconUser,
  IconUsers,
  IconWallet,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { parseMonthParam } from "./budget-screen/data.ts";
import { type CategoryFilter, parseFilterParam } from "./budget-screen/filter.ts";
import { BudgetOverviewPage } from "./budget-screen/page.tsx";
import { LanguageMenu, LanguageSubMenu } from "./language-menu.tsx";
import { useOfflineSync, useUserId } from "./offline/hooks.ts";
import { useGuardedSignOut } from "./offline/sign-out.tsx";
import { OfflineStatus } from "./offline/status.tsx";
import { queryClient } from "./query-client.ts";
import { AccountPage } from "./routes/account.tsx";
import { RegisterPage } from "./routes/accounts/register.tsx";
import { LoginPage, SetupPage } from "./routes/auth.tsx";
import { BankImportPage } from "./routes/bank/page.tsx";
import { InvitePage } from "./routes/invite.tsx";
import { MembersPage } from "./routes/members.tsx";
import { ReportsPage } from "./routes/reports/page.tsx";
import { RulesPage } from "./routes/rules/page.tsx";
import { ScheduledPage } from "./routes/scheduled/page.tsx";
import { SystemPage } from "./routes/system.tsx";
import { fetchSystem, systemQueryKey, updateAvailable } from "./routes/system-query.ts";
import { parseTagsParam, tagsParam } from "./routes/tags/filter.ts";
import { TagsPage } from "./routes/tags/page.tsx";
import { UsersPage } from "./routes/users.tsx";
import { WorkspaceNav } from "./routes/workspace-nav.tsx";
import { WorkspaceLayout, WorkspaceSettingsPage, WorkspacesPage } from "./routes/workspaces.tsx";
import { meQuery, safeRedirect, setupQuery, signOut } from "./session.ts";

const LAST_WORKSPACE_KEY = "bb.lastWorkspace";

/** Whether an update is available (the updater checks hourly); only the owner may ask. */
function useUpdateAvailable(enabled: boolean) {
  const system = useQuery({
    queryKey: systemQueryKey,
    queryFn: fetchSystem,
    retry: false,
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  return updateAvailable(system.data);
}

function readLastWorkspace(): string | null {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY);
  } catch {
    return null;
  }
}
function rememberWorkspace(id: string) {
  try {
    localStorage.setItem(LAST_WORKSPACE_KEY, id);
  } catch {
    // Not essential: the budget list is always one click away.
  }
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

function AppTitle() {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="nowrap">
      <Image src="/icon-192.png" alt="" w={34} h={34} radius="sm" />
      <Title order={4} visibleFrom="xs">
        {t("common.appName")}
      </Title>
    </Group>
  );
}

// --- Public pages (no session): first-run setup, login, invitations ---------------

function PublicLayout() {
  const { t } = useTranslation();
  return (
    <Box mih="100vh">
      <Group justify="space-between" p="md">
        <Title order={4}>{t("common.appName")}</Title>
        <LanguageMenu />
      </Group>
      <Container size={460} pb="xl">
        <Image src="/logo.png" alt="" w={180} h={180} mx="auto" mb="lg" />
        <Paper withBorder p="xl" radius="md">
          <Outlet />
        </Paper>
      </Container>
    </Box>
  );
}

const publicRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "public",
  component: PublicLayout,
});

const setupRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/setup",
  beforeLoad: async () => {
    if (!(await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/login" });
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = safeRedirect(search.redirect);
    return target ? { redirect: target } : {};
  },
  beforeLoad: async () => {
    if ((await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/setup" });
    if (await queryClient.fetchQuery(meQuery)) throw redirect({ to: "/" });
  },
  component: function Login() {
    const { redirect } = loginRoute.useSearch();
    return <LoginPage redirect={redirect} />;
  },
});

const inviteRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/invite/$token",
  component: InvitePage,
});

// --- Authenticated app --------------------------------------------------------

function AppLayout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  const user = me.data?.user;
  const workspaces = me.data?.workspaces ?? [];
  const singlePerson = me.data?.singlePerson ?? false;
  const isOwner = user?.instanceRole === "owner";
  const available = useUpdateAvailable(isOwner);
  const currentWorkspace = workspaces.find((b) => b.id === workspaceId);
  // Entries made offline are sent from here (ADR 0030); signing out warns about unsent ones.
  const userId = useUserId();
  useOfflineSync(userId);
  const guardedSignOut = useGuardedSignOut(async () => {
    await signOut();
    await navigate({ to: "/login" });
  });
  // Phones: the navigation is a drawer behind the burger and closes with every navigation.
  const [navOpened, nav] = useDisclosure(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on navigation only
  useEffect(() => nav.close(), [pathname]);

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header style={{ borderBottom: "var(--house-rule)" }}>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            {currentWorkspace && (
              <Burger
                opened={navOpened}
                onClick={nav.toggle}
                hiddenFrom="sm"
                size="sm"
                aria-label={t("shell.navigation")}
              />
            )}
            <Anchor
              aria-label={t("common.appName")}
              component={Link}
              to="/"
              underline="never"
              c="inherit"
            >
              <AppTitle />
            </Anchor>
          </Group>
          <Group gap="sm" wrap="nowrap">
            <OfflineStatus />
            {user && (
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon
                    variant="subtle"
                    size="lg"
                    aria-label={
                      available ? `${user.name} – ${t("system.updates.indicator")}` : user.name
                    }
                  >
                    <Indicator color="success" size={8} offset={2} disabled={!available}>
                      <IconUser size={20} stroke={1.5} style={{ display: "block" }} />
                    </Indicator>
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>{t("shell.loggedInAs", { name: user.name })}</Menu.Label>
                  {!singlePerson && (
                    <Menu.Sub>
                      <Menu.Sub.Target>
                        <Menu.Sub.Item
                          leftSection={<IconWallet size={14} />}
                          rightSection={<IconChevronRight size={14} />}
                        >
                          {t("shell.workspace")}
                        </Menu.Sub.Item>
                      </Menu.Sub.Target>
                      <Menu.Sub.Dropdown>
                        {workspaces.map((b) => (
                          <Menu.Item
                            key={b.id}
                            rightSection={b.id === workspaceId ? <IconCheck size={14} /> : null}
                            onClick={() =>
                              navigate({
                                to: "/workspaces/$workspaceId",
                                params: { workspaceId: b.id },
                              })
                            }
                          >
                            {b.name}
                          </Menu.Item>
                        ))}
                        {workspaces.length > 0 && <Menu.Divider />}
                        <Menu.Item
                          leftSection={<IconPlus size={14} />}
                          onClick={() => navigate({ to: "/workspaces" })}
                        >
                          {t("shell.newWorkspace")}
                        </Menu.Item>
                      </Menu.Sub.Dropdown>
                    </Menu.Sub>
                  )}
                  <LanguageSubMenu />
                  <Menu.Divider />
                  {!singlePerson && (
                    <Menu.Item
                      component={Link}
                      to="/workspaces"
                      leftSection={<IconLayoutList size={14} />}
                    >
                      {t("shell.allWorkspaces")}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    component={Link}
                    to="/account"
                    leftSection={<IconShieldLock size={14} />}
                  >
                    {t("shell.account")}
                  </Menu.Item>
                  {isOwner && !singlePerson && (
                    <Menu.Item
                      component={Link}
                      to="/admin/users"
                      leftSection={<IconUsers size={14} />}
                    >
                      {t("nav.users")}
                    </Menu.Item>
                  )}
                  {isOwner && (
                    <Menu.Item
                      component={Link}
                      to="/admin/system"
                      leftSection={<IconSettings size={14} />}
                      rightSection={
                        available ? (
                          <Box w={8} h={8} bg="teal" style={{ borderRadius: "50%" }} />
                        ) : null
                      }
                    >
                      {t("nav.system")}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    leftSection={<IconLogout size={14} />}
                    onClick={guardedSignOut.request}
                  >
                    {t("shell.logout")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        </Group>
      </AppShell.Header>
      {currentWorkspace && (
        // Phones only; on wider screens the navigation is part of the page (see WorkspaceLayout).
        <Drawer
          opened={navOpened}
          onClose={nav.close}
          hiddenFrom="sm"
          size={330}
          padding={0}
          withCloseButton={false}
          title={null}
          // The content is its own scroll container, sized to the dynamic viewport: 100% of the
          // fixed root is the large viewport on phones and cuts off the last entries behind the
          // browser bar. The empty header would only eat 60px.
          styles={{
            content: { borderRight: "var(--house-rule)", height: "100dvh", maxHeight: "100dvh" },
            header: { display: "none" },
          }}
        >
          <WorkspaceNav
            alwaysOpenAccounts
            workspaceId={currentWorkspace.id}
            name={currentWorkspace.name}
          />
        </Drawer>
      )}
      {guardedSignOut.dialog}
      <AppShell.Main>
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}

/** Route guard: first-run setup pending → /setup; nobody logged in → /login. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ location }) => {
    if ((await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/setup" });
    const me = await queryClient.fetchQuery(meQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    return { me };
  },
  component: AppLayout,
});

/**
 * `/` goes to the last used workspace, or the workspace list. In single-person mode the account's
 * only workspace always exists (the server creates it with the first `/me`).
 */
const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: ({ context: { me } }) => {
    const last = me.workspaces.find((b) => b.id === readLastWorkspace()) ?? me.workspaces[0];
    if (last) throw redirect({ to: "/workspaces/$workspaceId", params: { workspaceId: last.id } });
    if (me.singlePerson) throw new Error("single-person mode: the account has no workspace");
    throw redirect({ to: "/workspaces" });
  },
});

/** Single-person mode: screens about sharing and choosing workspaces lead to the workspace. */
const notInSinglePerson = ({ context: { me } }: { context: { me: { singlePerson: boolean } } }) => {
  if (me.singlePerson) throw redirect({ to: "/" });
};

const workspacesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces",
  beforeLoad: notInSinglePerson,
  component: WorkspacesPage,
});

const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces/$workspaceId",
  // Fresh membership data, so a budget that was just created, left or deleted is handled.
  beforeLoad: async ({ params }) => {
    const me = await queryClient.fetchQuery(meQuery);
    if (!me?.workspaces.some((b) => b.id === params.workspaceId))
      throw redirect({ to: "/workspaces" });
    rememberWorkspace(params.workspaceId);
  },
  component: WorkspaceLayout,
});
const workspaceOverviewRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/",
  validateSearch: (
    search: Record<string, unknown>,
  ): { month?: string; filter?: CategoryFilter } => {
    const month = parseMonthParam(search.month);
    const filter = parseFilterParam(search.filter);
    return { ...(month && { month }), ...(filter && { filter }) };
  },
  component: BudgetOverviewPage,
});
const workspaceSettingsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/settings",
  component: WorkspaceSettingsPage,
});
const membersRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/members",
  beforeLoad: notInSinglePerson,
  component: MembersPage,
});

// Bank import (credentials, connections) and import rules
const bankRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/bank",
  component: BankImportPage,
});
const rulesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/rules",
  component: RulesPage,
});

const reportsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/reports",
  component: ReportsPage,
});

const scheduledRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/scheduled",
  component: ScheduledPage,
});

// Accounts and transactions
const accountsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/accounts",
  // `?review=true` opens the "to review" filter (linked from the budget screen), `?tags=<id>,<id>`
  // the tag filter (linked from the tags tab).
  validateSearch: (search: Record<string, unknown>): { review?: boolean; tags?: string } => {
    const tags = tagsParam(parseTagsParam(search.tags));
    return {
      ...(search.review === true || search.review === "true" ? { review: true as const } : {}),
      ...(tags && { tags }),
    };
  },
  component: RegisterPage,
});
const accountRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/accounts/$accountId",
  validateSearch: (search: Record<string, unknown>): { tags?: string } => {
    const tags = tagsParam(parseTagsParam(search.tags));
    return tags ? { tags } : {};
  },
  component: RegisterPage,
});
const tagsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/tags",
  component: TagsPage,
});

const accountSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  component: AccountPage,
});

const systemRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/system",
  // Only the instance owner sees (and may use) the system page; the API enforces it as well.
  beforeLoad: ({ context: { me } }) => {
    if (me.user.instanceRole !== "owner") throw redirect({ to: "/" });
  },
  component: SystemPage,
});

const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/users",
  // Instance owner only; the API enforces it as well. Single-person mode has no other users.
  beforeLoad: ({ context: { me } }) => {
    if (me.user.instanceRole !== "owner" || me.singlePerson) throw redirect({ to: "/" });
  },
  component: UsersPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    publicRoute.addChildren([setupRoute, loginRoute, inviteRoute]),
    appRoute.addChildren([
      indexRoute,
      workspacesRoute,
      workspaceRoute.addChildren([
        workspaceOverviewRoute,
        membersRoute,
        workspaceSettingsRoute,
        bankRoute,
        rulesRoute,
        tagsRoute,
        scheduledRoute,
        reportsRoute,
        accountsRoute,
        accountRoute,
      ]),
      accountSettingsRoute,
      systemRoute,
      usersRoute,
    ]),
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
