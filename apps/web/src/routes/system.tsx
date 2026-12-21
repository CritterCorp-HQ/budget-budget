import type { Changes, Channel, CommitNote, UpdaterStatus } from "@budget-budget/updater";
import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Code,
  Container,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Text,
  Title,
  Typography,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClockPause,
  IconRefresh,
  IconRocket,
  IconShieldOff,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { HealthchecksAllowlistCard } from "./healthchecks-allowlist.tsx";
import { StatusIcon } from "./settings-status.tsx";
import { fetchSystem, type SystemInfo, systemQueryKey } from "./system-query.ts";

const CHANNELS: Channel[] = ["stable", "beta", "dev"];

export function SystemPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  /** Version that was running when we started an update; set until the new one answers. */
  const [updatingFrom, setUpdatingFrom] = useState<string | null>(null);

  const system = useQuery({
    queryKey: systemQueryKey,
    queryFn: fetchSystem,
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

  const setData = (data: SystemInfo) => queryClient.setQueryData(systemQueryKey, data);
  const check = useMutation({
    mutationFn: async () => (await api.admin.system.check.$post()).json(),
    onSuccess: setData,
  });
  const update = useMutation({
    mutationFn: async () => (await api.admin.system.update.$post()).json(),
    onMutate: () => setUpdatingFrom(system.data?.version ?? null),
    onSuccess: setData,
  });
  const channel = useMutation({
    mutationFn: async (value: Channel) =>
      (await api.admin.system.channel.$post({ json: { channel: value } })).json(),
    onSuccess: (data) => {
      if ("updater" in data) setData(data);
    },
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
              <Badge
                color="info"
                variant="light"
                leftSection={<Loader size={10} color="var(--cc-ink)" />}
              >
                {system.isError ? t("system.restarting") : t("system.updating")}
              </Badge>
            )}
          </Group>
        </Card>

        {system.isError && !updatingFrom && (
          <Alert color="danger" icon={<IconAlertTriangle />} title={t("system.unreachable")}>
            {String(system.error)}
          </Alert>
        )}

        {system.data && (
          <UpdatesCard
            info={system.data.updater}
            checking={check.isPending}
            updating={update.isPending || updatingFrom !== null}
            switchingTo={channel.isPending ? channel.variables : null}
            onCheck={() => check.mutate()}
            onUpdate={() => update.mutate()}
            onChannel={(value) => channel.mutate(value)}
          />
        )}

        <HealthchecksAllowlistCard />
      </Stack>
    </Container>
  );
}

function UpdatesCard({
  info,
  checking,
  updating,
  switchingTo,
  onCheck,
  onUpdate,
  onChannel,
}: {
  info: SystemInfo["updater"];
  checking: boolean;
  updating: boolean;
  switchingTo: Channel | null;
  onCheck: () => void;
  onUpdate: () => void;
  onChannel: (channel: Channel) => void;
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
        color="warning"
        icon={<IconAlertTriangle />}
        title={t("system.updates.updaterUnreachable")}
      />
    );
  }

  const { status } = info;
  const busy = isBusy(status) || checking || updating || switchingTo !== null;
  // Optional: during an update the app may briefly talk to the previous updater.
  const migrations = status.available?.migrations as
    | NonNullable<UpdaterStatus["available"]>["migrations"]
    | undefined;
  const blocked = (migrations?.problems.length ?? 0) > 0;
  // Optional too: an updater from before signature verification doesn't report it.
  const verification = status.verification as UpdaterStatus["verification"] | undefined;
  const rejected = verification?.rejected ?? null;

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

        <ChannelPicker
          status={status}
          switchingTo={switchingTo}
          disabled={busy}
          onChange={onChannel}
        />

        {status.behind && (
          <Alert color="gray" icon={<IconClockPause />}>
            <Trans
              i18nKey="system.updates.behind"
              values={{ version: status.behind.version }}
              components={{ code: <Code /> }}
            />
          </Alert>
        )}

        {status.available ? (
          <Alert color="success" icon={<IconRocket />} title={t("system.updates.availableTitle")}>
            <Text size="sm">
              <Code>{status.current?.version}</Code> → <Code>{status.available.version}</Code>
            </Text>
            {migrations && migrations.pending.length > 0 && (
              <Text size="sm" mt={4}>
                {t("system.updates.migrations.pending", { count: migrations.pending.length })}
              </Text>
            )}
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

        {blocked && (
          <Alert
            color="danger"
            icon={<IconAlertTriangle />}
            title={t("system.updates.migrations.blockedTitle")}
          >
            <Stack gap={4}>
              <Text size="sm">{t("system.updates.migrations.blockedBody")}</Text>
              {migrations?.problems.map((problem) => (
                <Text key={problem} size="sm" ff="monospace">
                  {problem}
                </Text>
              ))}
            </Stack>
          </Alert>
        )}

        {rejected && (
          <Alert
            color="danger"
            icon={<IconShieldOff />}
            title={t("system.updates.verification.rejectedTitle")}
          >
            <Stack gap={4}>
              <Text size="sm">{t("system.updates.verification.rejectedBody")}</Text>
              <Text size="sm" ff="monospace" style={{ overflowWrap: "anywhere" }}>
                {rejected.reason}
              </Text>
            </Stack>
          </Alert>
        )}

        {verification?.enabled === false && (
          <Alert
            color="warning"
            icon={<IconShieldOff />}
            title={t("system.updates.verification.offTitle")}
          >
            <Trans i18nKey="system.updates.verification.offBody" components={{ code: <Code /> }} />
          </Alert>
        )}

        {status.lastError && status.state === "failed" && !rejected && (
          <Alert color="danger" icon={<IconAlertTriangle />} title={t("system.updates.errorTitle")}>
            {status.lastError}
          </Alert>
        )}

        <Group>
          <Button
            variant="subtle"
            leftSection={<IconRefresh size={16} />}
            loading={checking || status.state === "checking"}
            disabled={busy}
            onClick={onCheck}
          >
            {t("system.updates.check")}
          </Button>
          {status.available && !blocked && (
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

        {status.available && (
          <ChangesView changes={status.available.changes} channel={status.channel} />
        )}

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
            {status.lastUpdate.ok === false &&
              (status.lastUpdate.rolledBack
                ? t("system.updates.lastUpdateRolledBack")
                : t("system.updates.lastUpdateFailed"))}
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

function ChannelPicker({
  status,
  switchingTo,
  disabled,
  onChange,
}: {
  status: UpdaterStatus;
  switchingTo: Channel | null;
  disabled: boolean;
  onChange: (channel: Channel) => void;
}) {
  const { t } = useTranslation();
  const value = switchingTo ?? status.channel;
  const readonly = status.channelBlocker === "env_readonly";
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        {t("system.updates.channel.label")}
      </Text>
      <Group gap="sm" wrap="nowrap">
        <SegmentedControl
          value={value ?? ""}
          disabled={disabled || readonly}
          onChange={(next) => onChange(next as Channel)}
          data={CHANNELS.map((c) => ({ value: c, label: t(`system.updates.channel.${c}`) }))}
        />
        {switchingTo && <Loader size="xs" />}
      </Group>
      <Text size="sm" c="dimmed">
        {readonly ? (
          <Trans i18nKey="system.updates.channel.readonly" components={{ code: <Code /> }} />
        ) : value ? (
          t(`system.updates.channel.${value}Hint`)
        ) : (
          <Trans i18nKey="system.updates.channel.none" components={{ code: <Code /> }} />
        )}
      </Text>
    </Stack>
  );
}

/** Release notes (and commits) between the running version and the available one. */
function ChangesView({ changes, channel }: { changes: Changes; channel: Channel | null }) {
  const { t } = useTranslation();
  const { date } = useFormat();
  const commits = <CommitList commits={changes.commits} repository={changes.repository} />;
  const showReleases = channel !== "dev" && changes.releases.length > 0;

  let body: ReactNode;
  if (showReleases) {
    body = (
      <>
        {changes.releases.map((release) => (
          <Card key={release.tag} withBorder padding="md">
            <Group gap="xs" mb="xs">
              <Title order={5}>{release.name}</Title>
              {release.prerelease && (
                <Badge size="sm" variant="light" color="gray">
                  {t("system.updates.changes.prerelease")}
                </Badge>
              )}
              <Text size="sm" c="dimmed">
                {date(release.publishedAt)}
              </Text>
            </Group>
            <ReleaseNotes markdown={release.body} />
          </Card>
        ))}
        {changes.commits.length > 0 && (
          <Accordion variant="contained">
            <Accordion.Item value="commits">
              <Accordion.Control>
                {t("system.updates.changes.allCommits", { count: changes.commits.length })}
              </Accordion.Control>
              <Accordion.Panel>{commits}</Accordion.Panel>
            </Accordion.Item>
          </Accordion>
        )}
      </>
    );
  } else if (changes.commits.length > 0) {
    body = (
      <>
        <Text size="sm" c="dimmed">
          {t("system.updates.changes.commits", { count: changes.commits.length })}
        </Text>
        {commits}
      </>
    );
  } else {
    body = (
      <Text size="sm" c="dimmed">
        {changes.known ? t("system.updates.changes.same") : t("system.updates.changes.unknown")}
      </Text>
    );
  }

  return (
    <Stack gap="sm">
      <Title order={5}>{t("system.updates.changes.title")}</Title>
      {body}
    </Stack>
  );
}

function ReleaseNotes({ markdown }: { markdown: string }) {
  return (
    <Typography fz="sm">
      <Markdown
        components={{
          // GitHub's generated notes use ## per category; keep them below the release title.
          h1: ({ children }) => <Title order={6}>{children}</Title>,
          h2: ({ children }) => <Title order={6}>{children}</Title>,
          h3: ({ children }) => <Title order={6}>{children}</Title>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {markdown}
      </Markdown>
    </Typography>
  );
}

function CommitList({ commits, repository }: { commits: CommitNote[]; repository: string | null }) {
  const { date } = useFormat();
  return (
    <Stack gap={4}>
      {commits.map((commit) => (
        <Group key={commit.sha} gap="xs" wrap="nowrap" align="baseline">
          <Code style={{ flexShrink: 0 }}>{commit.sha.slice(0, 7)}</Code>
          <Text size="sm" style={{ flex: 1, minWidth: 0 }}>
            {linkPullRequests(commit.subject, repository)}
          </Text>
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
            {date(commit.date)}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

/** Turns "(#35)" in a squash-merge subject into a link to the pull request. */
function linkPullRequests(subject: string, repository: string | null): ReactNode {
  if (!repository) return subject;
  return subject.split(/(#\d+)/).map((part, i) => {
    const pr = /^#(\d+)$/.exec(part)?.[1];
    if (!pr) return part;
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
      <Anchor key={i} href={`https://github.com/${repository}/pull/${pr}`} target="_blank">
        {part}
      </Anchor>
    );
  });
}

function StateBadge({ status }: { status: UpdaterStatus }) {
  const { t } = useTranslation();
  switch (status.state) {
    case "checking":
      return (
        <Badge size="sm" leftSection={<StatusIcon status="info" />} color="info" variant="light">
          {t("system.state.checking")}
        </Badge>
      );
    case "updating":
      return (
        <Badge size="sm" leftSection={<StatusIcon status="info" />} color="info" variant="light">
          {t("system.state.updating")}
        </Badge>
      );
    case "failed":
      return (
        <Badge
          size="sm"
          leftSection={<StatusIcon status="danger" />}
          color="danger"
          variant="light"
        >
          {t("system.state.failed")}
        </Badge>
      );
    default:
      return status.available ? (
        <Badge size="sm" leftSection={<StatusIcon status="success" />} color="success">
          {t("system.state.available")}
        </Badge>
      ) : (
        <Badge size="sm" color="gray" variant="light">
          {t("system.state.current")}
        </Badge>
      );
  }
}

function isBusy(status: UpdaterStatus) {
  return status.state === "checking" || status.state === "updating";
}
