import type { UpdaterStatus } from "@budget-budget/updater";
import {
  Accordion,
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Container,
  Group,
  Loader,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck, IconRefresh, IconRocket } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";

type SystemInfo = Awaited<ReturnType<Awaited<ReturnType<typeof api.admin.system.$get>>["json"]>>;

export function SystemPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  /** Version that was running when we started an update; set until the new one answers. */
  const [updatingFrom, setUpdatingFrom] = useState<string | null>(null);

  const system = useQuery({
    queryKey: ["admin", "system"],
    queryFn: async () => {
      const res = await api.admin.system.$get();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (updatingFrom || query.state.status === "error") return 2000;
      if (data?.updater.kind === "unreachable") return 5000;
      if (data?.updater.kind === "ok" && isBusy(data.updater.status)) return 2000;
      return false;
    },
  });

  // The new version is up: reload so the browser gets its frontend too.
  useEffect(() => {
    if (updatingFrom && system.data && system.data.version !== updatingFrom) {
      window.location.reload();
    }
    if (
      updatingFrom &&
      system.data?.updater.kind === "ok" &&
      system.data.updater.status.state === "failed"
    ) {
      setUpdatingFrom(null);
    }
  }, [updatingFrom, system.data]);

  const setData = (data: SystemInfo) => queryClient.setQueryData(["admin", "system"], data);
  const check = useMutation({
    mutationFn: async () => (await api.admin.system.check.$post()).json(),
    onSuccess: setData,
  });
  const update = useMutation({
    mutationFn: async () => (await api.admin.system.update.$post()).json(),
    onMutate: () => setUpdatingFrom(system.data?.version ?? null),
    onSuccess: setData,
  });

  return (
    <Container size="sm" py="md">
      <Stack gap="lg">
        <Title order={2}>{t("system.title")}</Title>

        <Card withBorder padding="lg">
          <Group justify="space-between">
            <div>
              <Text size="sm" c="dimmed">
                {t("system.runningVersion")}
              </Text>
              <Text fw={600} ff="monospace">
                {system.data?.version ?? "…"}
              </Text>
            </div>
            {updatingFrom && (
              <Badge color="blue" variant="light" leftSection={<Loader size={10} color="blue" />}>
                {system.isError ? t("system.restarting") : t("system.updating")}
              </Badge>
            )}
          </Group>
        </Card>

        {system.isError && !updatingFrom && (
          <Alert color="red" icon={<IconAlertTriangle />} title={t("system.unreachable")}>
            {String(system.error)}
          </Alert>
        )}

        {system.data && (
          <UpdatesCard
            info={system.data.updater}
            checking={check.isPending}
            updating={update.isPending || updatingFrom !== null}
            onCheck={() => check.mutate()}
            onUpdate={() => update.mutate()}
          />
        )}
      </Stack>
    </Container>
  );
}

function UpdatesCard({
  info,
  checking,
  updating,
  onCheck,
  onUpdate,
}: {
  info: SystemInfo["updater"];
  checking: boolean;
  updating: boolean;
  onCheck: () => void;
  onUpdate: () => void;
}) {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const formatDate = (iso: string | null) => (iso ? dateTime(iso) : "—");

  if (info.kind === "unconfigured") {
    return (
      <Alert color="gray" title={t("system.updates.unconfiguredTitle")}>
        <Trans i18nKey="system.updates.unconfiguredBody" components={{ code: <Code /> }} />
      </Alert>
    );
  }
  if (info.kind === "unreachable") {
    return (
      <Alert
        color="orange"
        icon={<IconAlertTriangle />}
        title={t("system.updates.updaterUnreachable")}
      >
        <Text size="sm">{info.message}</Text>
      </Alert>
    );
  }

  const { status } = info;
  const busy = isBusy(status) || checking || updating;

  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start">
          <div>
            <Title order={4}>{t("system.updates.title")}</Title>
            <Text size="sm" c="dimmed">
              {t("system.updates.lastChecked", { date: formatDate(status.lastCheckedAt) })}
            </Text>
          </div>
          <StateBadge status={status} />
        </Group>

        {status.available ? (
          <Alert color="teal" icon={<IconRocket />} title={t("system.updates.availableTitle")}>
            <Text size="sm">
              <Code>{status.current?.version}</Code> → <Code>{status.available.version}</Code>
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              {t("system.updates.backupNotice")}
            </Text>
          </Alert>
        ) : (
          status.current && (
            <Text size="sm">
              <IconCircleCheck size={16} style={{ verticalAlign: "text-bottom" }} />{" "}
              <Trans
                i18nKey="system.updates.upToDate"
                values={{ version: status.current.version }}
                components={{ code: <Code /> }}
              />
            </Text>
          )
        )}

        {status.lastError && status.state === "failed" && (
          <Alert color="red" icon={<IconAlertTriangle />} title={t("system.updates.errorTitle")}>
            {status.lastError}
          </Alert>
        )}

        <Group>
          <Button
            variant="default"
            leftSection={<IconRefresh size={16} />}
            loading={checking || status.state === "checking"}
            disabled={busy}
            onClick={onCheck}
          >
            {t("system.updates.check")}
          </Button>
          {status.available && (
            <Button
              leftSection={<IconRocket size={16} />}
              loading={updating || status.state === "updating"}
              disabled={busy}
              onClick={onUpdate}
            >
              {t("system.updates.install")}
            </Button>
          )}
        </Group>

        {status.lastUpdate && (
          <Text size="sm" c="dimmed">
            <Trans
              i18nKey="system.updates.lastUpdate"
              values={{
                date: formatDate(status.lastUpdate.finishedAt ?? status.lastUpdate.startedAt),
                from: status.lastUpdate.from,
                to: status.lastUpdate.to,
              }}
              components={{ code: <Code /> }}
            />{" "}
            {status.lastUpdate.ok === true && t("system.updates.lastUpdateOk")}
            {status.lastUpdate.ok === false && t("system.updates.lastUpdateFailed")}
            {status.lastUpdate.backupFile && (
              <>
                {" · "}
                <Trans
                  i18nKey="system.updates.backup"
                  values={{ file: status.lastUpdate.backupFile }}
                  components={{ code: <Code /> }}
                />
              </>
            )}
          </Text>
        )}

        {status.log.length > 0 && (
          <Accordion variant="contained">
            <Accordion.Item value="log">
              <Accordion.Control>{t("system.updates.log")}</Accordion.Control>
              <Accordion.Panel>
                <Code block>{status.log.slice(-50).join("\n")}</Code>
              </Accordion.Panel>
            </Accordion.Item>
          </Accordion>
        )}
      </Stack>
    </Card>
  );
}

function StateBadge({ status }: { status: UpdaterStatus }) {
  const { t } = useTranslation();
  switch (status.state) {
    case "checking":
      return <Badge variant="light">{t("system.state.checking")}</Badge>;
    case "updating":
      return <Badge variant="light">{t("system.state.updating")}</Badge>;
    case "failed":
      return (
        <Badge color="red" variant="light">
          {t("system.state.failed")}
        </Badge>
      );
    default:
      return status.available ? (
        <Badge color="teal">{t("system.state.available")}</Badge>
      ) : (
        <Badge color="gray" variant="light">
          {t("system.state.current")}
        </Badge>
      );
  }
}

function isBusy(status: UpdaterStatus) {
  return status.state === "checking" || status.state === "updating";
}
