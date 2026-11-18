import {
  Anchor,
  AppShell,
  Box,
  Container,
  Group,
  Image,
  Indicator,
  Menu,
  Paper,
  Select,
  Title,
} from "@mantine/core";
import { IconLogout, IconSettings, IconShieldLock, IconUser } from "@tabler/icons-react";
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
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { parseMonthParam } from "./budget-screen/data.ts";
import { type CategoryFilter, parseFilterParam } from "./budget-screen/filter.ts";
import { BudgetOverviewPage } from "./budget-screen/page.tsx";
import { LanguageMenu } from "./language-menu.tsx";
import { queryClient } from "./query-client.ts";
import { AccountPage } from "./routes/account.tsx";
import { RegisterPage } from "./routes/accounts/register.tsx";
import { LoginPage, SetupPage } from "./routes/auth.tsx";
import { BankImportPage } from "./routes/bank/page.tsx";
import { BudgetLayout, BudgetSettingsPage, BudgetsPage } from "./routes/budgets.tsx";
import { InvitePage } from "./routes/invite.tsx";
import { MembersPage } from "./routes/members.tsx";
import { ReportsPage } from "./routes/reports/page.tsx";
import { RulesPage } from "./routes/rules/page.tsx";
import { ScheduledPage } from "./routes/scheduled/page.tsx";
import { SystemPage } from "./routes/system.tsx";
import { fetchSystem, systemQueryKey, updateAvailable } from "./routes/system-query.ts";
import { meQuery, safeRedirect, setupQuery, signOut } from "./session.ts";

const LAST_BUDGET_KEY = "bb.lastBudget";
const NEW_BUDGET = "__new__";

/** The System page link, with a dot when an update is available (the updater checks hourly). */
function SystemLink() {
  const { t } = useTranslation();
  const system = useQuery({
    queryKey: systemQueryKey,
    queryFn: fetchSystem,
    retry: false,
    staleTime: 5 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  const available = updateAvailable(system.data);
  return (
    <Anchor
      component={Link}
      to="/admin/system"
      c="dimmed"
      aria-label={
        available ? `${t("nav.system")} – ${t("system.updates.indicator")}` : t("nav.system")
      }
      title={available ? t("system.updates.indicator") : undefined}
    >
      <Indicator color="teal" size={8} offset={2} disabled={!available}>
        <IconSettings size={20} stroke={1.5} style={{ display: "block" }} />
      </Indicator>
    </Anchor>
  );
}

function readLastBudget(): string | null {
  try {
    return localStorage.getItem(LAST_BUDGET_KEY);
  } catch {
    return null;
  }
}
function rememberBudget(id: string) {
  try {
    localStorage.setItem(LAST_BUDGET_KEY, id);
  } catch {
    // Not essential: the budget list is always one click away.
  }
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

function AppTitle() {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="nowrap">
      <Image src="/favicon.png" alt="" w={32} h={32} />
      <Title order={4}>{t("common.appName")}</Title>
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
  const { budgetId } = useParams({ strict: false }) as { budgetId?: string };
  const user = me.data?.user;

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="md" wrap="nowrap">
            <Anchor component={Link} to="/" underline="never" c="inherit">
              <AppTitle />
            </Anchor>
            {me.data && (
              <Select
                size="xs"
                w={200}
                aria-label={t("shell.budget")}
                placeholder={t("shell.budget")}
                allowDeselect={false}
                value={budgetId ?? null}
                data={[
                  ...me.data.budgets.map((b) => ({ value: b.id, label: b.name })),
                  { value: NEW_BUDGET, label: t("shell.newBudget") },
                ]}
                onChange={(value) => {
                  if (value === NEW_BUDGET) navigate({ to: "/budgets" });
                  else if (value)
                    navigate({ to: "/budgets/$budgetId", params: { budgetId: value } });
                }}
              />
            )}
          </Group>
          <Group gap="sm" wrap="nowrap">
            <LanguageMenu />
            {user?.instanceRole === "owner" && <SystemLink />}
            {user && (
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <Anchor component="button" type="button" c="dimmed" aria-label={user.name}>
                    <IconUser size={20} stroke={1.5} />
                  </Anchor>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>{t("shell.loggedInAs", { name: user.name })}</Menu.Label>
                  <Menu.Item component={Link} to="/budgets">
                    {t("shell.allBudgets")}
                  </Menu.Item>
                  <Menu.Item
                    component={Link}
                    to="/account"
                    leftSection={<IconShieldLock size={14} />}
                  >
                    {t("shell.account")}
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<IconLogout size={14} />}
                    onClick={async () => {
                      await signOut();
                      await navigate({ to: "/login" });
                    }}
                  >
                    {t("shell.logout")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        </Group>
      </AppShell.Header>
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

/** `/` goes to the last used budget, or the budget list. */
const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: ({ context: { me } }) => {
    const last = me.budgets.find((b) => b.id === readLastBudget()) ?? me.budgets[0];
    if (last) throw redirect({ to: "/budgets/$budgetId", params: { budgetId: last.id } });
    throw redirect({ to: "/budgets" });
  },
});

const budgetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/budgets",
  component: BudgetsPage,
});

const budgetRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/budgets/$budgetId",
  // Fresh membership data, so a budget that was just created, left or deleted is handled.
  beforeLoad: async ({ params }) => {
    const me = await queryClient.fetchQuery(meQuery);
    if (!me?.budgets.some((b) => b.id === params.budgetId)) throw redirect({ to: "/budgets" });
    rememberBudget(params.budgetId);
  },
  component: BudgetLayout,
});
const budgetOverviewRoute = createRoute({
  getParentRoute: () => budgetRoute,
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
const budgetSettingsRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/settings",
  component: BudgetSettingsPage,
});
const membersRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/members",
  component: MembersPage,
});

// Bank import (credentials, connections) and import rules
const bankRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/bank",
  component: BankImportPage,
});
const rulesRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/rules",
  component: RulesPage,
});

const reportsRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/reports",
  component: ReportsPage,
});

const scheduledRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/scheduled",
  component: ScheduledPage,
});

// Accounts and transactions
const accountsRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/accounts",
  // `?review=true` opens the "to review" filter (linked from the budget screen).
  validateSearch: (search: Record<string, unknown>): { review?: boolean } =>
    search.review === true || search.review === "true" ? { review: true } : {},
  component: RegisterPage,
});
const accountRoute = createRoute({
  getParentRoute: () => budgetRoute,
  path: "/accounts/$accountId",
  component: RegisterPage,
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

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    publicRoute.addChildren([setupRoute, loginRoute, inviteRoute]),
    appRoute.addChildren([
      indexRoute,
      budgetsRoute,
      budgetRoute.addChildren([
        budgetOverviewRoute,
        membersRoute,
        budgetSettingsRoute,
        bankRoute,
        rulesRoute,
        scheduledRoute,
        reportsRoute,
        accountsRoute,
        accountRoute,
      ]),
      accountSettingsRoute,
      systemRoute,
    ]),
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
