import { Alert, Badge, Button, Group, Loader, Paper, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { describeUserAgent } from "../user-agent.ts";
import styles from "./settings.module.css";
import { StatusIcon } from "./settings-status.tsx";

const sessionsKey = ["account-sessions"] as const;

/** The signed-in user's own sessions: see where they are signed in and end sessions (ADR 0024). */
export function SessionsCard() {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const queryClient = useQueryClient();

  const sessions = useQuery({
    queryKey: sessionsKey,
    queryFn: async () => {
      const res = await api.account.sessions.$get();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: sessionsKey });

  const revoke = useMutation({
    mutationFn: async (id: string) => {
      const res = await api.account.sessions[":id"].$delete({ param: { id } });
      // 404: it ended in the meantime, which is what was asked for.
      if (!res.ok && res.status !== 404) throw new Error(t("account.sessions.failed"));
    },
    onSettled: refresh,
  });
  const revokeOthers = useMutation({
    mutationFn: async () => {
      const res = await api.account.sessions["revoke-others"].$post();
      if (!res.ok) throw new Error(t("account.sessions.failed"));
      return (await res.json()).revoked;
    },
    onSettled: refresh,
  });

  const others = sessions.data?.filter((s) => !s.current).length ?? 0;
  const error = revoke.error ?? revokeOthers.error;

  return (
    <Paper withBorder p="lg" radius="md">
      <Stack gap="md">
        <Title order={3}>{t("account.sessions.title")}</Title>
        <Text size="sm">{t("account.sessions.intro")}</Text>
        <Text size="sm" c="dimmed">
          {t("account.sessions.lifetime")}
        </Text>

        {sessions.isPending ? (
          <Loader size="sm" />
        ) : sessions.isError ? (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {t("account.sessions.failed")}
          </Alert>
        ) : (
          <Stack gap="xs">
            {sessions.data.map((session) => {
              const device = describeUserAgent(session.userAgent);
              return (
                <Paper key={session.id} withBorder p="sm" radius="sm">
                  <Group justify="space-between" align="flex-start">
                    <Stack className={styles.rowDetails} gap={2}>
                      <Group gap="xs">
                        <Text fw={600}>
                          {device
                            ? t("account.sessions.device", {
                                browser: device.browser,
                                os: device.os,
                              })
                            : t("account.sessions.unknownDevice")}
                        </Text>
                        {session.current && (
                          <Badge
                            className={styles.badge}
                            size="sm"
                            leftSection={<StatusIcon status="success" />}
                            color="success"
                            variant="light"
                          >
                            {t("account.sessions.thisDevice")}
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" c="dimmed">
                        {[
                          session.ipAddress &&
                            t("account.sessions.address", { ip: session.ipAddress }),
                          t("account.sessions.signedInAt", { date: dateTime(session.createdAt) }),
                          t("account.sessions.lastActive", {
                            date: dateTime(session.lastActiveAt),
                          }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </Stack>
                    {!session.current && (
                      <Button
                        className={styles.rowAction}
                        variant="subtle"
                        size="xs"
                        loading={revoke.isPending && revoke.variables === session.id}
                        onClick={() => revoke.mutate(session.id)}
                      >
                        {t("account.sessions.revoke")}
                      </Button>
                    )}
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
        {revokeOthers.isSuccess && (
          <Alert color="success" icon={<IconCheck size={16} />}>
            {t("account.sessions.revoked", { count: revokeOthers.data })}
          </Alert>
        )}
        {sessions.data && (
          <Group>
            {others > 0 ? (
              <Button
                variant="subtle"
                loading={revokeOthers.isPending}
                onClick={() => revokeOthers.mutate()}
              >
                {t("account.sessions.revokeOthers")}
              </Button>
            ) : (
              <Text size="sm" c="dimmed">
                {t("account.sessions.onlyThisDevice")}
              </Text>
            )}
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
