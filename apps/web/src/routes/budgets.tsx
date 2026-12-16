import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Flex,
  Group,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { meQuery } from "../session.ts";
import { BudgetNav } from "./budget-nav.tsx";
import { YnabImport } from "./ynab-import.tsx";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF"];

export function useWorkspaceId() {
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  if (!workspaceId) throw new Error("workspaceId missing in route");
  return workspaceId;
}

/** The current budget (from the URL) with the user's role in it. */
export function useCurrentBudget() {
  const workspaceId = useWorkspaceId();
  const me = useQuery(meQuery);
  return me.data?.budgets.find((b) => b.id === workspaceId);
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
      const res = await api.workspaces.$post({ json: { name: name.trim(), currency } });
      if (!res.ok) throw new Error(t("budgets.createFailed"));
      return res.json();
    },
    onSuccess: async (budget) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: budget.id } });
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
                navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: budget.id } })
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

/** Frame of everything under `/workspaces/$workspaceId`: navigation (wide screens) next to the page. */
export function BudgetLayout() {
  const budget = useCurrentBudget();
  const workspaceId = useWorkspaceId();
  if (!budget) return null;
  // The navigation scrolls with the page: one scroll position, not two.
  return (
    <Flex gap="xl" align="flex-start" maw={1500} mx="auto">
      <Box w={260} visibleFrom="sm" style={{ flexShrink: 0 }}>
        <BudgetNav
          workspaceId={workspaceId}
          name={budget.name}
          currency={budget.currency}
          canEdit={budget.role !== "viewer"}
        />
      </Box>
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Outlet />
      </Box>
    </Flex>
  );
}

export function BudgetSettingsPage() {
  const { t } = useTranslation();
  const budget = useCurrentBudget();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const rename = useMutation({
    mutationFn: async (next: string) => {
      const res = await api.workspaces[":workspaceId"].$patch({
        param: { workspaceId },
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
      const res = await api.workspaces[":workspaceId"].$delete({ param: { workspaceId } });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/workspaces" });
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
