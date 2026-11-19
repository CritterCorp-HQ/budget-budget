import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Flex,
  Group,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { meQuery } from "../session.ts";
import { AccountsNav } from "./accounts/accounts-nav.tsx";
import { YnabImport } from "./ynab-import.tsx";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF"];

export function useBudgetId() {
  const { budgetId } = useParams({ strict: false }) as { budgetId?: string };
  if (!budgetId) throw new Error("budgetId missing in route");
  return budgetId;
}

/** The current budget (from the URL) with the user's role in it. */
export function useCurrentBudget() {
  const budgetId = useBudgetId();
  const me = useQuery(meQuery);
  return me.data?.budgets.find((b) => b.id === budgetId);
}

export function BudgetsPage() {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("EUR");

  const create = useMutation({
    mutationFn: async () => {
      const res = await api.budgets.$post({ json: { name: name.trim(), currency } });
      if (!res.ok) throw new Error(t("budgets.createFailed"));
      return res.json();
    },
    onSuccess: async (budget) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/budgets/$budgetId", params: { budgetId: budget.id } });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Stack gap="lg" maw={640} mx="auto">
      <Group justify="space-between">
        <Title order={2}>{t("budgets.title")}</Title>
        <YnabImport />
      </Group>
      {me.isError && <Alert color="red">{t("budgets.loadFailed")}</Alert>}
      {me.data?.budgets.length === 0 && <Text c="dimmed">{t("budgets.empty")}</Text>}
      {me.data?.budgets.map((budget) => (
        <Card key={budget.id} withBorder padding="md">
          <Group justify="space-between">
            <div>
              <Text fw={600}>{budget.name}</Text>
              <Group gap="xs">
                <Badge variant="light" color="gray">
                  {t(`roles.${budget.role}`)}
                </Badge>
                <Text size="sm" c="dimmed">
                  {budget.currency}
                </Text>
              </Group>
            </div>
            <Button
              variant="default"
              onClick={() =>
                navigate({ to: "/budgets/$budgetId", params: { budgetId: budget.id } })
              }
            >
              {t("budgets.open")}
            </Button>
          </Group>
        </Card>
      ))}

      <Card withBorder padding="lg">
        <form onSubmit={submit}>
          <Stack gap="sm">
            <Title order={4}>{t("budgets.createTitle")}</Title>
            <Group align="flex-end" grow>
              <TextInput
                label={t("budgets.name")}
                placeholder={t("budgets.namePlaceholder")}
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <TextInput
                label={t("budgets.currency")}
                list="currencies"
                maxLength={3}
                minLength={3}
                required
                value={currency}
                onChange={(e) => setCurrency(e.currentTarget.value.toUpperCase())}
              />
              <datalist id="currencies">
                {CURRENCIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Group>
            {create.isError && (
              <Alert color="red" icon={<IconAlertTriangle size={16} />}>
                {create.error.message}
              </Alert>
            )}
            <Group>
              <Button type="submit" loading={create.isPending}>
                {t("budgets.create")}
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>
    </Stack>
  );
}

/** Frame of everything under `/budgets/$budgetId`: title and section tabs. */
export function BudgetLayout() {
  const { t } = useTranslation();
  const budget = useCurrentBudget();
  // Subscribes to navigation; reading `router.state` directly wouldn't re-render the tabs.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const section =
    (["members", "settings", "bank", "rules", "tags", "scheduled", "reports"] as const).find(
      (tab) => pathname.endsWith(`/${tab}`),
    ) ?? (pathname.includes("/accounts") ? null : "overview");
  const navigate = useNavigate();
  const budgetId = useBudgetId();

  if (!budget) return null;
  return (
    <Flex
      direction={{ base: "column", md: "row" }}
      gap="xl"
      align="flex-start"
      maw={1400}
      mx="auto"
    >
      <Box w={{ base: "100%", md: 260 }} style={{ flexShrink: 0 }}>
        <AccountsNav
          budgetId={budgetId}
          currency={budget.currency}
          canEdit={budget.role !== "viewer"}
        />
      </Box>
      <Stack gap="md" style={{ flex: 1, minWidth: 0, width: "100%" }}>
        <Title order={2}>{budget.name}</Title>
        <Tabs
          value={section}
          onChange={(value) =>
            navigate({
              to:
                value === "members"
                  ? "/budgets/$budgetId/members"
                  : value === "settings"
                    ? "/budgets/$budgetId/settings"
                    : value === "bank"
                      ? "/budgets/$budgetId/bank"
                      : value === "rules"
                        ? "/budgets/$budgetId/rules"
                        : value === "tags"
                          ? "/budgets/$budgetId/tags"
                          : value === "scheduled"
                            ? "/budgets/$budgetId/scheduled"
                            : value === "reports"
                              ? "/budgets/$budgetId/reports"
                              : "/budgets/$budgetId",
              params: { budgetId },
            })
          }
        >
          <Tabs.List>
            <Tabs.Tab value="overview">{t("budget.overview")}</Tabs.Tab>
            <Tabs.Tab value="reports">{t("budget.reports")}</Tabs.Tab>
            <Tabs.Tab value="bank">{t("budget.bank")}</Tabs.Tab>
            <Tabs.Tab value="scheduled">{t("budget.scheduled")}</Tabs.Tab>
            <Tabs.Tab value="rules">{t("budget.rules")}</Tabs.Tab>
            <Tabs.Tab value="tags">{t("budget.tags")}</Tabs.Tab>
            <Tabs.Tab value="members">{t("budget.members")}</Tabs.Tab>
            <Tabs.Tab value="settings">{t("budget.settings")}</Tabs.Tab>
          </Tabs.List>
        </Tabs>
        <Outlet />
      </Stack>
    </Flex>
  );
}

export function BudgetSettingsPage() {
  const { t } = useTranslation();
  const budget = useCurrentBudget();
  const budgetId = useBudgetId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const rename = useMutation({
    mutationFn: async (next: string) => {
      const res = await api.budgets[":budgetId"].$patch({
        param: { budgetId },
        json: { name: next },
      });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: async () => {
      setName(null);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.budgets[":budgetId"].$delete({ param: { budgetId } });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/budgets" });
    },
  });

  if (!budget) return null;
  return (
    <Stack gap="lg">
      <Text>{t("budget.yourRole", { role: t(`roles.${budget.role}`) })}</Text>

      {budget.role === "owner" && (
        <Card withBorder padding="lg">
          <Stack gap="md">
            <Title order={4}>{t("budget.settings")}</Title>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (name?.trim()) rename.mutate(name.trim());
              }}
            >
              <Group align="flex-end">
                <TextInput
                  label={t("budget.rename")}
                  maxLength={100}
                  value={name ?? budget.name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  style={{ flex: 1 }}
                />
                <Button
                  type="submit"
                  variant="default"
                  loading={rename.isPending}
                  disabled={name === null}
                >
                  {t("budget.save")}
                </Button>
              </Group>
            </form>
            {confirmDelete ? (
              <Alert color="red" icon={<IconAlertTriangle size={16} />}>
                <Stack gap="sm">
                  <Text size="sm">{t("budget.deleteConfirm", { name: budget.name })}</Text>
                  <Group>
                    <Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
                      {t("budget.deleteReally")}
                    </Button>
                    <Button variant="default" onClick={() => setConfirmDelete(false)}>
                      {t("budget.cancel")}
                    </Button>
                  </Group>
                </Stack>
              </Alert>
            ) : (
              <Group>
                <Button variant="subtle" color="red" onClick={() => setConfirmDelete(true)}>
                  {t("budget.delete")}
                </Button>
              </Group>
            )}
          </Stack>
        </Card>
      )}
    </Stack>
  );
}
