import {
  Alert,
  Badge,
  Button,
  CopyButton,
  Group,
  Loader,
  MultiSelect,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { meQuery } from "../session.ts";
import styles from "./settings.module.css";
import { StatusIcon } from "./settings-status.tsx";

const tokensKey = ["account-tokens"] as const;

/** The signed-in user's personal API tokens: create, list, revoke (ADR 0027). */
export function ApiTokensCard() {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [missingBudget, setMissingBudget] = useState(false);
  const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
  const [scope, setScope] = useState<"read" | "write">("read");
  const [expiresInDays, setExpiresInDays] = useState<string>("");
  /** The plain token of the one just created: lives in this state only and is never fetched again. */
  const [created, setCreated] = useState<string | null>(null);

  const tokens = useQuery({
    queryKey: tokensKey,
    queryFn: async () => {
      const res = await api.account.tokens.$get();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: tokensKey });

  const create = useMutation({
    mutationFn: async () => {
      const res = await api.account.tokens.$post({
        json: {
          name: name.trim(),
          scope,
          workspaceIds,
          ...(expiresInDays && { expiresInDays: Number(expiresInDays) }),
        },
      });
      if (!res.ok) throw new Error(t("account.apiTokens.failed"));
      return (await res.json()).token;
    },
    onSuccess: (token) => {
      setCreated(token);
      setCreating(false);
      setName("");
      setWorkspaceIds([]);
      setScope("read");
      setExpiresInDays("");
    },
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => {
      const res = await api.account.tokens[":id"].$delete({ param: { id } });
      if (!res.ok && res.status !== 404) throw new Error(t("account.apiTokens.failed"));
    },
    onSettled: refresh,
  });

  const workspaces = me.data?.workspaces ?? [];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setMissingBudget(workspaceIds.length === 0);
    if (name.trim() && workspaceIds.length > 0) create.mutate();
  };
  const error = create.error ?? revoke.error;

  return (
    <Paper withBorder p="lg" radius="md">
      <Stack gap="md">
        <Title order={3}>{t("account.apiTokens.title")}</Title>
        <Text size="sm">{t("account.apiTokens.intro")}</Text>

        {created && (
          <Alert
            icon={<StatusIcon size={18} status="success" />}
            color="success"
            title={t("account.apiTokens.createdTitle")}
          >
            <Stack gap="xs">
              <Text size="sm">{t("account.apiTokens.createdHint")}</Text>
              <Group wrap="nowrap" gap="xs">
                <Text ff="monospace" size="sm" style={{ wordBreak: "break-all" }}>
                  {created}
                </Text>
                <CopyButton value={created}>
                  {({ copied, copy }) => (
                    <Button
                      variant="light"
                      size="xs"
                      leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                      onClick={copy}
                    >
                      {copied ? t("account.apiTokens.copied") : t("account.apiTokens.copy")}
                    </Button>
                  )}
                </CopyButton>
              </Group>
              <Group>
                <Button size="xs" variant="subtle" onClick={() => setCreated(null)}>
                  {t("account.apiTokens.done")}
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {tokens.isPending ? (
          <Loader size="sm" />
        ) : tokens.isError ? (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {t("account.apiTokens.failed")}
          </Alert>
        ) : tokens.data.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t("account.apiTokens.empty")}
          </Text>
        ) : (
          <Stack gap="xs">
            {tokens.data.map((token) => {
              const expired = token.expiresAt !== null && new Date(token.expiresAt) <= new Date();
              return (
                <Paper key={token.id} withBorder p="sm" radius="sm">
                  <Group justify="space-between" align="flex-start">
                    <Stack className={styles.rowDetails} gap={2}>
                      <Group gap="xs">
                        <Text fw={600}>{token.name}</Text>
                        <Badge
                          size="sm"
                          leftSection={
                            <StatusIcon status={token.scope === "write" ? "warning" : "gray"} />
                          }
                          color={token.scope === "write" ? "warning" : "gray"}
                          variant="light"
                        >
                          {token.scope === "write"
                            ? t("account.apiTokens.write")
                            : t("account.apiTokens.read")}
                        </Badge>
                        {expired && (
                          <Badge
                            size="sm"
                            leftSection={<StatusIcon status="danger" />}
                            color="danger"
                            variant="light"
                          >
                            {t("account.apiTokens.expired")}
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" ff="monospace" c="dimmed">
                        {token.prefix}…
                      </Text>
                      <Text size="sm" c="dimmed">
                        {token.workspaces.map((b) => b.name).join(", ")}
                      </Text>
                      <Text size="sm" c="dimmed">
                        {[
                          token.expiresAt
                            ? t("account.apiTokens.expires", { date: dateTime(token.expiresAt) })
                            : t("account.apiTokens.neverExpires"),
                          token.lastUsedAt
                            ? t("account.apiTokens.lastUsed", { date: dateTime(token.lastUsedAt) })
                            : t("account.apiTokens.neverUsed"),
                        ].join(" · ")}
                      </Text>
                    </Stack>
                    <Button
                      className={styles.rowAction}
                      variant="subtle"
                      size="xs"
                      loading={revoke.isPending && revoke.variables === token.id}
                      onClick={() => {
                        if (
                          window.confirm(t("account.apiTokens.revokeConfirm", { name: token.name }))
                        )
                          revoke.mutate(token.id);
                      }}
                    >
                      {t("account.apiTokens.revoke")}
                    </Button>
                  </Group>
                </Paper>
              );
            })}
          </Stack>
        )}

        {error && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {error.message}
          </Alert>
        )}

        {creating ? (
          <form onSubmit={submit}>
            <Stack gap="sm">
              <TextInput
                label={t("account.apiTokens.name")}
                pattern=".*\S.*"
                placeholder={t("account.apiTokens.namePlaceholder")}
                value={name}
                maxLength={100}
                required
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <MultiSelect
                label={t("account.apiTokens.workspaces")}
                data={workspaces.map((b) => ({ value: b.id, label: b.name }))}
                value={workspaceIds}
                nothingFoundMessage={t("account.apiTokens.noWorkspaces")}
                required
                error={missingBudget ? t("account.apiTokens.chooseBudget") : undefined}
                onChange={(ids) => {
                  setWorkspaceIds(ids);
                  setMissingBudget(false);
                }}
              />
              <div>
                <Text size="sm" fw={500} mb={4}>
                  {t("account.apiTokens.scope")}
                </Text>
                <SegmentedControl
                  value={scope}
                  onChange={(v) => setScope(v as "read" | "write")}
                  data={[
                    { value: "read", label: t("account.apiTokens.scopeRead") },
                    { value: "write", label: t("account.apiTokens.scopeWrite") },
                  ]}
                />
              </div>
              <Select
                label={t("account.apiTokens.expiry")}
                allowDeselect={false}
                value={expiresInDays}
                onChange={(v) => setExpiresInDays(v ?? "")}
                data={[
                  { value: "", label: t("account.apiTokens.expiryNever") },
                  { value: "30", label: t("account.apiTokens.expiry30") },
                  { value: "90", label: t("account.apiTokens.expiry90") },
                  { value: "365", label: t("account.apiTokens.expiry365") },
                ]}
              />
              <Group>
                <Button type="submit" loading={create.isPending}>
                  {t("account.apiTokens.submit")}
                </Button>
                <Button variant="subtle" onClick={() => setCreating(false)}>
                  {t("account.apiTokens.cancel")}
                </Button>
              </Group>
            </Stack>
          </form>
        ) : (
          <Group>
            <Button
              variant="subtle"
              onClick={() => {
                setCreated(null);
                setMissingBudget(false);
                setCreating(true);
              }}
            >
              {t("account.apiTokens.create")}
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
