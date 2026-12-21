import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../api.ts";
import styles from "./settings.module.css";
import { StatusIcon } from "./settings-status.tsx";

const ERRORS = {
  empty: "system.healthchecks.errors.empty",
  invalid: "system.healthchecks.errors.invalid",
  too_broad: "system.healthchecks.errors.too_broad",
  use_ipv4_form: "system.healthchecks.errors.use_ipv4_form",
  duplicate_entry: "system.healthchecks.errors.duplicate_entry",
  too_many_entries: "system.healthchecks.errors.too_many_entries",
} as const;

const queryKey = ["admin", "healthchecks-allowlist"] as const;

/**
 * Instance owner only (System page): which local hosts and networks Healthchecks ping URLs may
 * point to. Everything else that is not a public address is refused (SSRF protection).
 */
export function HealthchecksAllowlistCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");

  const entries = useQuery({
    queryKey,
    queryFn: async () => {
      const res = await api.admin.healthchecks.allowlist.$get();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).entries;
    },
  });

  const add = useMutation({
    mutationFn: async (entry: string) => {
      const res = await api.admin.healthchecks.allowlist.$post({ json: { value: entry } });
      if (res.ok) return;
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        reason?: string;
      } | null;
      throw new Error(body?.reason ?? body?.error ?? "failed");
    },
    onSuccess: () => {
      setValue("");
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const res = await api.admin.healthchecks.allowlist[":id"].$delete({ param: { id } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });

  const errorKey = add.error?.message;

  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <div>
          <Title order={4}>{t("system.healthchecks.title")}</Title>
          <Text size="sm" c="dimmed">
            <Trans i18nKey="system.healthchecks.description" components={{ code: <Code /> }} />
          </Text>
        </div>

        {entries.isError && (
          <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
            {t("system.healthchecks.loadFailed")}
          </Alert>
        )}
        {entries.data?.length === 0 && (
          <Text size="sm" c="dimmed">
            {t("system.healthchecks.empty")}
          </Text>
        )}
        <Stack gap={6}>
          {entries.data?.map((entry) => (
            <Group key={entry.id} justify="space-between" wrap="nowrap">
              <Group gap="xs" wrap="nowrap">
                <Code>{entry.value}</Code>
                <Badge size="sm" variant="light" color="gray">
                  {t(`system.healthchecks.kind.${entry.kind}`)}
                </Badge>
              </Group>
              <ActionIcon
                variant="subtle"
                color="danger"
                aria-label={t("system.healthchecks.remove")}
                loading={remove.isPending && remove.variables === entry.id}
                onClick={() => remove.mutate(entry.id)}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          ))}
        </Stack>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) add.mutate(value);
          }}
        >
          <Group className={styles.fields} align="flex-start">
            <TextInput
              style={{ flex: 1 }}
              aria-label={t("system.healthchecks.entry")}
              required
              pattern=".*\S.*"
              placeholder="healthchecks.home.lan · 192.168.1.20 · 192.168.1.0/24"
              value={value}
              onChange={(e) => setValue(e.currentTarget.value)}
              error={
                errorKey
                  ? t(
                      ERRORS[errorKey as keyof typeof ERRORS] ??
                        "system.healthchecks.errors.failed",
                    )
                  : undefined
              }
            />
            <Button type="submit" loading={add.isPending}>
              {t("system.healthchecks.add")}
            </Button>
          </Group>
        </form>
      </Stack>
    </Card>
  );
}
