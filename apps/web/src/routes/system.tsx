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
import { api } from "../api.ts";

type SystemInfo = Awaited<ReturnType<Awaited<ReturnType<typeof api.admin.system.$get>>["json"]>>;

const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" });
const formatDate = (iso: string | null) => (iso ? dateTime.format(new Date(iso)) : "—");

export function SystemPage() {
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
        <Title order={2}>System</Title>

        <Card withBorder padding="lg">
          <Group justify="space-between">
            <div>
              <Text size="sm" c="dimmed">
                Laufende Version
              </Text>
              <Text fw={600} ff="monospace">
                {system.data?.version ?? "…"}
              </Text>
            </div>
            {updatingFrom && (
              <Badge color="blue" variant="light" leftSection={<Loader size={10} color="blue" />}>
                {system.isError ? "Neustart …" : "Update läuft"}
              </Badge>
            )}
          </Group>
        </Card>

        {system.isError && !updatingFrom && (
          <Alert color="red" icon={<IconAlertTriangle />} title="Server nicht erreichbar">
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
  if (info.kind === "unconfigured") {
    return (
      <Alert color="gray" title="Updates aus der Oberfläche sind nicht eingerichtet">
        Dafür braucht es den <Code>updater</Code>-Dienst aus der mitgelieferten{" "}
        <Code>compose.yaml</Code> (siehe docs/operations/deployment.md).
      </Alert>
    );
  }
  if (info.kind === "unreachable") {
    return (
      <Alert color="orange" icon={<IconAlertTriangle />} title="Updater nicht erreichbar">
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
            <Title order={4}>Updates</Title>
            <Text size="sm" c="dimmed">
              Zuletzt geprüft: {formatDate(status.lastCheckedAt)}
            </Text>
          </div>
          <StateBadge status={status} />
        </Group>

        {status.available ? (
          <Alert color="teal" icon={<IconRocket />} title="Neue Version verfügbar">
            <Text size="sm">
              <Code>{status.current?.version}</Code> → <Code>{status.available.version}</Code>
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              Vor dem Update wird die Datenbank gesichert. Die App ist während des Neustarts kurz
              nicht erreichbar.
            </Text>
          </Alert>
        ) : (
          status.current && (
            <Text size="sm">
              <IconCircleCheck size={16} style={{ verticalAlign: "text-bottom" }} /> Aktuell (
              <Code>{status.current.version}</Code>)
            </Text>
          )
        )}

        {status.lastError && status.state === "failed" && (
          <Alert color="red" icon={<IconAlertTriangle />} title="Fehler">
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
            Nach Updates suchen
          </Button>
          {status.available && (
            <Button
              leftSection={<IconRocket size={16} />}
              loading={updating || status.state === "updating"}
              disabled={busy}
              onClick={onUpdate}
            >
              Jetzt aktualisieren
            </Button>
          )}
        </Group>

        {status.lastUpdate && (
          <Text size="sm" c="dimmed">
            Letztes Update {formatDate(status.lastUpdate.finishedAt ?? status.lastUpdate.startedAt)}
            : <Code>{status.lastUpdate.from}</Code> → <Code>{status.lastUpdate.to}</Code>{" "}
            {status.lastUpdate.ok === true && "erfolgreich"}
            {status.lastUpdate.ok === false && "fehlgeschlagen"}
            {status.lastUpdate.backupFile && (
              <>
                {" "}
                · Backup <Code>{status.lastUpdate.backupFile}</Code>
              </>
            )}
          </Text>
        )}

        {status.log.length > 0 && (
          <Accordion variant="contained">
            <Accordion.Item value="log">
              <Accordion.Control>Protokoll</Accordion.Control>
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
  switch (status.state) {
    case "checking":
      return <Badge variant="light">Prüft …</Badge>;
    case "updating":
      return <Badge variant="light">Aktualisiert …</Badge>;
    case "failed":
      return (
        <Badge color="red" variant="light">
          Fehler
        </Badge>
      );
    default:
      return status.available ? (
        <Badge color="teal">Update verfügbar</Badge>
      ) : (
        <Badge color="gray" variant="light">
          Aktuell
        </Badge>
      );
  }
}

function isBusy(status: UpdaterStatus) {
  return status.state === "checking" || status.state === "updating";
}
