import { MAX_WORKSPACE_NAME_LENGTH } from "@budget-budget/core";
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
import { meQuery, useSinglePerson } from "../session.ts";
import { StatusIcon } from "../status-icon.tsx";
import { InflationSettings } from "./inflation-settings.tsx";
import styles from "./settings.module.css";
import { SettingsPage } from "./settings-page.tsx";
import { WorkspaceNav } from "./workspace-nav.tsx";
import { YnabImport } from "./ynab-import.tsx";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF"];

export function useWorkspaceId() {
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  if (!workspaceId) throw new Error("workspaceId missing in route");
  return workspaceId;
}

/** The current workspace (from the URL) with the user's role in it. */
export function useCurrentWorkspace() {
  const workspaceId = useWorkspaceId();
  const me = useQuery(meQuery);
  return me.data?.workspaces.find((b) => b.id === workspaceId);
}

export function WorkspacesPage() {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("EUR");

  const create = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces.$post({ json: { name: name.trim() } });
      if (!res.ok) throw new Error(t("workspaces.createFailed"));
      const workspace = await res.json();
      // The budget starts in the default currency; no account exists yet, so it can still change.
      if (currency !== "EUR") {
        const settings = await api.workspaces[":workspaceId"]["budget-settings"].$patch({
          param: { workspaceId: workspace.id },
          json: { currency },
        });
        if (!settings.ok) throw new Error(t("workspaces.createFailed"));
      }
      return workspace;
    },
    onSuccess: async (workspace) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: workspace.id } });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <SettingsPage>
      <Group justify="space-between">
        <Title order={2}>{t("workspaces.title")}</Title>
        <YnabImport />
      </Group>
      {me.isError && (
        <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
          {t("workspaces.loadFailed")}
        </Alert>
      )}
      {me.data?.workspaces.length === 0 && <Text c="dimmed">{t("workspaces.empty")}</Text>}
      {me.data?.workspaces.map((workspace) => (
        <Card key={workspace.id} withBorder padding="md">
          <Group justify="space-between">
            <div>
              <Text fw={600}>{workspace.name}</Text>
              <Badge size="sm" variant="light" color="gray">
                {t(`roles.${workspace.role}`)}
              </Badge>
            </div>
            <Button
              variant="subtle"
              onClick={() =>
                navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: workspace.id } })
              }
            >
              {t("workspaces.open")}
            </Button>
          </Group>
        </Card>
      ))}

      <Card withBorder padding="lg">
        <form onSubmit={submit}>
          <Stack gap="sm">
            <Title order={4}>{t("workspaces.createTitle")}</Title>
            <Group className={styles.fields} align="flex-end" grow preventGrowOverflow={false}>
              <TextInput
                label={t("workspaces.name")}
                pattern=".*\S.*"
                placeholder={t("workspaces.namePlaceholder")}
                required
                maxLength={MAX_WORKSPACE_NAME_LENGTH}
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <TextInput
                label={t("workspaces.currency")}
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
              <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
                {create.error.message}
              </Alert>
            )}
            <Group>
              <Button type="submit" loading={create.isPending}>
                {t("workspaces.create")}
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>
    </SettingsPage>
  );
}

/** Frame of everything under `/workspaces/$workspaceId`: navigation (wide screens) next to the page. */
export function WorkspaceLayout() {
  const workspace = useCurrentWorkspace();
  const workspaceId = useWorkspaceId();
  if (!workspace) return null;
  // The navigation scrolls with the page: one scroll position, not two.
  return (
    <Flex gap="xl" align="flex-start" maw={1500} mx="auto">
      <Box w={260} visibleFrom="sm" style={{ flexShrink: 0 }}>
        <WorkspaceNav workspaceId={workspaceId} name={workspace.name} />
      </Box>
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Outlet />
      </Box>
    </Flex>
  );
}

export function WorkspaceSettingsPage() {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const singlePerson = useSinglePerson();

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

  if (!workspace) return null;
  return (
    <Stack gap="lg">
      {!singlePerson && (
        <Text>{t("workspace.yourRole", { role: t(`roles.${workspace.role}`) })}</Text>
      )}

      {workspace.role === "owner" && (
        <Card withBorder padding="lg">
          <Stack gap="md">
            <Title order={4}>{t("workspace.settings")}</Title>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (name?.trim() && name.trim() !== workspace.name) rename.mutate(name.trim());
              }}
            >
              <Group align="flex-end">
                <TextInput
                  label={t("workspace.rename")}
                  required
                  pattern=".*\S.*"
                  error={rename.error?.message}
                  maxLength={MAX_WORKSPACE_NAME_LENGTH}
                  value={name ?? workspace.name}
                  onChange={(e) => {
                    rename.reset();
                    setName(e.currentTarget.value);
                  }}
                  style={{ flex: 1 }}
                />
                <Button type="submit" loading={rename.isPending}>
                  {t("workspace.save")}
                </Button>
              </Group>
            </form>
            {singlePerson ? null : confirmDelete ? (
              <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
                <Stack gap="sm">
                  <Text size="sm">{t("workspace.deleteConfirm", { name: workspace.name })}</Text>
                  <Group>
                    <Button
                      color="danger"
                      loading={remove.isPending}
                      onClick={() => remove.mutate()}
                    >
                      {t("workspace.deleteReally")}
                    </Button>
                    <Button variant="subtle" onClick={() => setConfirmDelete(false)}>
                      {t("workspace.cancel")}
                    </Button>
                  </Group>
                </Stack>
              </Alert>
            ) : (
              <Group>
                <Button variant="subtle" onClick={() => setConfirmDelete(true)}>
                  {t("workspace.delete")}
                </Button>
              </Group>
            )}
          </Stack>
        </Card>
      )}

      {workspace.role !== "viewer" && <InflationSettings workspaceId={workspaceId} />}
    </Stack>
  );
}
