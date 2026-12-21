import { Alert, Badge, Button, Group, Modal, Table, Text } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { api } from "../../api.ts";
import { notify } from "../../notify.tsx";
import { StatusIcon } from "../settings-status.tsx";

export function syncErrorText(error: string, t: TFunction) {
  // A run can contain several account-prefixed errors.
  return error
    .replaceAll("provider_unreachable", t("bankSync.unreachable"))
    .replaceAll("provider_error", t("bankSync.providerError"));
}

const runsKey = (workspaceId: string, connectionId: string) =>
  ["workspaces", workspaceId, "bank", "runs", connectionId] as const;

async function fetchRuns(workspaceId: string, connectionId: string) {
  const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"].runs.$get({
    param: { workspaceId, connectionId },
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()).runs;
}

interface RunStats {
  accounts?: { fetched: number; imported: number; matched: number; skipped: number }[];
}

const statusColor = { running: "info", succeeded: "success", failed: "danger" } as const;

/**
 * The import runs of a connection. With `limit`, only the latest runs and a button that opens the
 * whole log (`title` names it) in a modal.
 */
export function ImportHistory({
  workspaceId,
  connectionId,
  limit,
  title,
}: {
  workspaceId: string;
  connectionId: string;
  limit?: number;
  title?: string;
}) {
  const { t } = useTranslation();
  const [fullOpen, full] = useDisclosure(false);
  const { data: runs, isError } = useQuery({
    queryKey: runsKey(workspaceId, connectionId),
    queryFn: () => fetchRuns(workspaceId, connectionId),
  });
  if (isError)
    return (
      <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
        {t("bankSync.loadFailed")}
      </Alert>
    );
  if (!runs) return null;
  if (runs.length === 0) return <Text c="dimmed">{t("bankSync.noRuns")}</Text>;
  if (limit === undefined) return <RunsTable runs={runs} />;

  return (
    <>
      <RunsTable runs={runs.slice(0, limit)} />
      {runs.length > limit && (
        <Group>
          <Button variant="subtle" size="compact-sm" onClick={full.open}>
            {t("bankSync.showAll")}
          </Button>
        </Group>
      )}
      <Modal opened={fullOpen} onClose={full.close} title={title} size="xl">
        <RunsTable runs={runs} />
      </Modal>
    </>
  );
}

function RunsTable({ runs }: { runs: Awaited<ReturnType<typeof fetchRuns>> }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" });

  return (
    <Table.ScrollContainer minWidth={560}>
      <Table>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t("bankSync.time")}</Table.Th>
            <Table.Th>{t("bankSync.trigger")}</Table.Th>
            <Table.Th>{t("bankSync.status")}</Table.Th>
            <Table.Th>{t("bankSync.result")}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {runs.map((run) => {
            const accounts = (run.stats as RunStats | null)?.accounts ?? [];
            const sum = (key: "imported" | "matched" | "skipped") =>
              accounts.reduce((total, a) => total + a[key], 0);
            return (
              <Table.Tr key={run.id}>
                <Table.Td>{format.format(new Date(run.startedAt))}</Table.Td>
                <Table.Td>{t(`bankSync.triggers.${run.trigger}`)}</Table.Td>
                <Table.Td>
                  <Badge
                    size="sm"
                    leftSection={<StatusIcon status={statusColor[run.status]} />}
                    color={statusColor[run.status]}
                    variant="light"
                  >
                    {t(`bankSync.statuses.${run.status}`)}
                  </Badge>
                </Table.Td>
                <Table.Td>
                  {run.error ? (
                    <Text size="sm">
                      <StatusIcon status="danger" />
                      {syncErrorText(run.error, t)}
                    </Text>
                  ) : (
                    <Text size="sm">
                      {t("bankSync.stats", {
                        imported: sum("imported"),
                        matched: sum("matched"),
                        skipped: sum("skipped"),
                      })}
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/** Runs one sync with the user present; throws the HTTP status as message when it can't start. */
export async function requestSync(workspaceId: string, connectionId: string) {
  const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"].sync.$post({
    param: { workspaceId, connectionId },
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()).run;
}

/** Starts a sync with the user present and refreshes what it changes. */
export function useSyncNow(workspaceId: string, connectionId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const sync = useMutation({
    mutationFn: () => requestSync(workspaceId, connectionId),
    onSuccess: (run) => {
      if (run.status === "failed") {
        notify({
          color: "danger",
          message: run.error ? syncErrorText(run.error, t) : t("bankSync.failed"),
        });
      } else {
        notify({ color: "success", message: t("bankSync.done") });
      }
    },
    onError: (error) =>
      notify({
        color: "danger",
        message: error.message === "409" ? t("bankSync.cannotSync") : t("bankSync.failed"),
      }),
    // A sync touches transactions, balances, the budget month and the connection itself.
    onSettled: () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId] }),
  });
  return sync;
}

export function SyncNowButton({
  workspaceId,
  connectionId,
}: {
  workspaceId: string;
  connectionId: string;
}) {
  const { t } = useTranslation();
  const sync = useSyncNow(workspaceId, connectionId);
  return (
    <Button variant="light" loading={sync.isPending} onClick={() => sync.mutate()}>
      {t("bankSync.syncNow")}
    </Button>
  );
}
