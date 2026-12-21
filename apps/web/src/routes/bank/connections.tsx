import {
  ActionIcon,
  Alert,
  Avatar,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconRefresh,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api.ts";
import { useFormat } from "../../i18n/format.ts";
import { notify } from "../../notify.tsx";
import { accountsQuery } from "../accounts/queries.ts";
import { StatusIcon } from "../settings-status.tsx";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import {
  ImportHistory,
  requestSync,
  SyncNowButton,
  syncErrorText,
  useSyncNow,
} from "./import-history.tsx";
import {
  aspspsQuery,
  type BankAccountRow,
  type BankConnection,
  bankRoot,
  useBankConnections,
  useBankCredentials,
  useReauthorize,
} from "./queries.ts";

const COUNTRIES = ["DE", "AT", "CH", "NL", "FR", "ES", "IT", "BE", "LU", "IE", "PL", "DK", "SE"];
const SCHEDULES = ["off", "daily", "twice_daily", "four_times_daily"] as const;
const ACCOUNT_TYPES = [
  "checking",
  "savings",
  "credit_card",
  "cash",
  "loan",
  "investment",
  "other",
] as const;
const STATUSES = ["active", "pending_authorization", "expired", "revoked", "error"] as const;
const statusKey = (s: string) => STATUSES.find((x) => x === s) ?? "error";
const NEW_ACCOUNT = "__new__";
const IGNORE = "__ignore__";

/** What the browser returns with after the bank redirect (`?connection=…&bankError=…`). */
function readCallbackParams() {
  const params = new URLSearchParams(window.location.search);
  return { connection: params.get("connection"), error: params.get("bankError") };
}

const canEdit = (role: string | undefined) => role === "owner" || role === "editor";

/** Bank connections of the budget: link, map accounts, renew access, schedule, Healthchecks. */
export function ConnectionsSection() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const credentials = useBankCredentials(workspaceId);
  const ready = Boolean(credentials.data?.credentials);
  const connections = useBankConnections(workspaceId, ready);
  const [linkOpen, link] = useDisclosure(false);
  const [callback, setCallback] = useState(readCallbackParams);
  const editable = canEdit(budget?.role);

  const loaded = connections.isSuccess;
  useEffect(() => {
    if (!callback.connection && !callback.error) return;
    window.history.replaceState(null, "", window.location.pathname);
  }, [callback]);
  useEffect(() => {
    if (!loaded || !callback.connection) return;
    document
      .getElementById(`bank-connection-${callback.connection}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded, callback.connection]);

  if (credentials.isPending) return null;
  if (!ready) {
    return (
      <Stack gap="xs">
        <Title order={3}>{t("bankConnections.title")}</Title>
        <Text c="dimmed">{t("bankConnections.needCredentials")}</Text>
      </Stack>
    );
  }

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>{t("bankConnections.title")}</Title>
        {editable && <Button onClick={link.open}>{t("bankConnections.link")}</Button>}
      </Group>
      {callback.error && (
        <Alert
          icon={<StatusIcon size={18} status="danger" />}
          color="danger"
          withCloseButton
          onClose={() => setCallback({ ...callback, error: null })}
        >
          {t("bankConnections.callbackError", {
            reason: t(`bankConnections.callbackReasons.${callback.error}`, {
              defaultValue: callback.error,
            }),
          })}
        </Alert>
      )}
      {callback.connection && !callback.error && (
        <Alert
          icon={<StatusIcon size={18} status="success" />}
          color="success"
          withCloseButton
          onClose={() => setCallback({ ...callback, connection: null })}
        >
          {t("bankConnections.callbackOk")}
        </Alert>
      )}
      {connections.isPending && <Loader size="sm" />}
      {connections.isError && (
        <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
          {t("bankConnections.loadFailed")}
        </Alert>
      )}
      {connections.data?.connections.length === 0 && (
        <Text c="dimmed">{t("bankConnections.empty")}</Text>
      )}
      {connections.data && connections.data.connections.length > 0 && (
        <ConnectionList
          connections={connections.data.connections}
          editable={editable}
          highlighted={callback.connection}
        />
      )}
      <LinkModal opened={linkOpen} onClose={link.close} />
    </Stack>
  );
}

function LinkModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const [country, setCountry] = useState("DE");
  const [search, setSearch] = useState("");
  const banks = useQuery({ ...aspspsQuery(workspaceId, country), enabled: opened });

  const start = useMutation({
    mutationFn: async (bank: { name: string; country: string }) => {
      const res = await api.workspaces[":workspaceId"].bank.connections.$post({
        param: { workspaceId },
        json: { aspspName: bank.name, aspspCountry: bank.country },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.assign((await res.json()).url);
    },
  });

  const needle = search.trim().toLowerCase();
  const shown = (banks.data ?? []).filter((b) => b.name.toLowerCase().includes(needle));

  return (
    <Modal opened={opened} onClose={onClose} title={t("bankConnections.linkTitle")} size="lg">
      <Stack>
        <Select
          label={t("bankConnections.country")}
          data={COUNTRIES.map((c) => ({ value: c, label: c }))}
          value={country}
          onChange={(value) => value && setCountry(value)}
          allowDeselect={false}
        />
        <TextInput
          label={t("bankConnections.searchBank")}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
        {banks.isPending && <Loader size="sm" />}
        {banks.isError && (
          <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
            {t("bankConnections.banksFailed")}
          </Alert>
        )}
        {start.isError && (
          <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
            {t("bankConnections.linkFailed")}
          </Alert>
        )}
        <ScrollArea.Autosize mah={360}>
          <Stack gap={4}>
            {shown.map((bank) => (
              <UnstyledButton
                key={`${bank.country}-${bank.name}`}
                disabled={start.isPending}
                onClick={() => start.mutate(bank)}
                p="xs"
              >
                <Group wrap="nowrap">
                  <Avatar src={bank.logo} size="sm" radius="sm">
                    {bank.name.slice(0, 1)}
                  </Avatar>
                  <Text size="sm">{bank.name}</Text>
                </Group>
              </UnstyledButton>
            ))}
            {banks.isSuccess && shown.length === 0 && (
              <Text c="dimmed" size="sm">
                {t("bankConnections.noBanks")}
              </Text>
            )}
          </Stack>
        </ScrollArea.Autosize>
      </Stack>
    </Modal>
  );
}

const statusColor: Record<string, string> = {
  active: "success",
  pending_authorization: "warning",
  expired: "danger",
  revoked: "danger",
  error: "danger",
};

/** From this many days before expiry the access counts as expiring (as the budget screen banner). */
const EXPIRING_DAYS = 14;

/** The connections as a compact table: one row each, the configuration unfolds below it. */
function ConnectionList({
  connections,
  editable,
  highlighted,
}: {
  connections: BankConnection[];
  editable: boolean;
  highlighted: string | null;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const importable = connections.filter(canImport);

  // Sequentially, so the bank isn't hit in parallel and one failure doesn't stop the others.
  const importAll = useMutation({
    mutationFn: async () => {
      let succeeded = 0;
      for (const connection of importable) {
        try {
          const run = await requestSync(workspaceId, connection.id);
          if (run.status !== "failed") succeeded++;
        } catch {
          // Counted as failed; the row shows the reason once the list reloads.
        }
      }
      return { succeeded, total: importable.length };
    },
    onSuccess: ({ succeeded, total }) =>
      notify({
        color: succeeded === total ? "success" : "danger",
        message: t("bankConnections.importAllDone", { succeeded, total }),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId] }),
  });

  return (
    <Stack gap="xs">
      {editable && (
        <Group justify="flex-end">
          <Tooltip
            label={t("bankConnections.importAllNone")}
            disabled={importable.length > 0}
            events={{ hover: true, focus: true, touch: true }}
          >
            <Button
              variant="light"
              leftSection={<IconRefresh size={16} />}
              loading={importAll.isPending}
              disabled={importable.length === 0}
              onClick={() => importAll.mutate()}
            >
              {t("bankConnections.importAll")}
            </Button>
          </Tooltip>
        </Group>
      )}
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={40} />
              <Table.Th>{t("bankConnections.bank")}</Table.Th>
              <Table.Th>{t("bankConnections.bankAccount")}</Table.Th>
              <Table.Th>{t("bankConnections.mapTo")}</Table.Th>
              <Table.Th>{t("bankConnections.lastImport")}</Table.Th>
              <Table.Th>{t("bankConnections.validity")}</Table.Th>
              {editable && <Table.Th />}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {connections.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                all={connections}
                editable={editable}
                highlighted={highlighted === connection.id}
                importingAll={importAll.isPending}
              />
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

/** Why a connection can't be imported from right now, or `null` if it can. */
const importBlocker = (connection: BankConnection) =>
  connection.status !== "active"
    ? ("notActive" as const)
    : connection.bankAccounts.some((b) => b.accountId)
      ? null
      : ("notMapped" as const);
const canImport = (connection: BankConnection) => importBlocker(connection) === null;

/** "DE89 … 3000" or the account name for the compact row. */
const shortIban = (iban: string | null) =>
  iban && iban.length > 8 ? `${iban.slice(0, 4)} … ${iban.slice(-4)}` : iban;

function ConnectionRow({
  connection,
  all,
  editable,
  highlighted,
  importingAll,
}: {
  connection: BankConnection;
  all: BankConnection[];
  editable: boolean;
  highlighted: boolean;
  importingAll: boolean;
}) {
  const { t } = useTranslation();
  const { date, dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const reauthorize = useReauthorize(workspaceId);
  const sync = useSyncNow(workspaceId, connection.id);
  const blocker = importBlocker(connection);
  // A connection that just came back from the bank opens: its accounts need mapping.
  const [open, setOpen] = useState(highlighted);
  const active = connection.status === "active";
  const expiring = active && (connection.daysRemaining ?? Infinity) <= EXPIRING_DAYS;
  const accounts = connection.bankAccounts;
  const columns = editable ? 7 : 6;

  return (
    <>
      <Table.Tr
        id={`bank-connection-${connection.id}`}
        onClick={() => setOpen((o) => !o)}
        style={{ cursor: "pointer", verticalAlign: "top" }}
        {...(open && { bg: "var(--mantine-color-default-hover)" })}
      >
        <Table.Td>
          <ActionIcon
            variant="subtle"
            aria-expanded={open}
            aria-label={t(open ? "bankConnections.hideDetails" : "bankConnections.showDetails", {
              bank: connection.aspspName,
            })}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((o) => !o);
            }}
          >
            {open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
          </ActionIcon>
        </Table.Td>
        <Table.Td>
          <Text size="sm" fw={500}>
            {connection.aspspName}
          </Text>
        </Table.Td>
        <Table.Td>
          {accounts.length === 0 ? (
            <Text size="sm" c="dimmed">
              –
            </Text>
          ) : (
            <Stack gap={2}>
              {accounts.map((b) => (
                <Text
                  key={b.id}
                  size="sm"
                  truncate
                  maw={220}
                  {...(b.vanishedAt && { c: "dimmed" })}
                  {...(b.iban && { title: b.iban })}
                >
                  {b.name ?? shortIban(b.iban)}
                  {b.name && b.iban && (
                    <Text span size="xs" c="dimmed" ff="monospace">
                      {" "}
                      {b.iban.slice(-4)}
                    </Text>
                  )}
                </Text>
              ))}
            </Stack>
          )}
        </Table.Td>
        <Table.Td>
          <Stack gap={2}>
            {accounts.map((b) => (
              <Text key={b.id} size="sm" truncate maw={200} {...(!b.accountId && { c: "dimmed" })}>
                {b.accountName ?? t("bankConnections.ignore")}
              </Text>
            ))}
          </Stack>
        </Table.Td>
        <Table.Td>
          <Group gap={4} wrap="nowrap">
            <Text size="sm" {...(!connection.lastSyncedAt && { c: "dimmed" })}>
              {connection.lastSyncedAt ? dateTime(connection.lastSyncedAt) : "–"}
            </Text>
            {connection.lastError ? (
              <Tooltip label={syncErrorText(connection.lastError, t)} multiline maw={320}>
                <Group
                  gap={2}
                  wrap="nowrap"
                  bg="var(--mantine-color-danger-filled)"
                  c="black"
                  px={4}
                >
                  <IconAlertTriangle size={16} aria-hidden />
                  <Text size="xs">{t("bankConnections.importFailed")}</Text>
                </Group>
              </Tooltip>
            ) : (
              connection.lastSyncedAt && (
                <Group
                  gap={2}
                  wrap="nowrap"
                  bg="var(--mantine-color-success-filled)"
                  c="black"
                  px={4}
                >
                  <IconCircleCheck size={16} aria-hidden />
                  <Text size="xs">{t("bankConnections.importSucceeded")}</Text>
                </Group>
              )
            )}
          </Group>
        </Table.Td>
        <Table.Td>
          {active ? (
            <Text
              size="sm"
              {...(expiring && {
                bg: "var(--mantine-color-warning-filled)",
                c: "black",
                fw: 600,
                px: 4,
              })}
              {...(connection.validUntil && { title: date(connection.validUntil) })}
            >
              {expiring && <StatusIcon status="warning" />}{" "}
              {connection.daysRemaining === null
                ? "–"
                : t("bankConnections.daysLeft", { count: connection.daysRemaining })}
            </Text>
          ) : (
            <Badge
              size="sm"
              leftSection={<StatusIcon status={statusColor[connection.status] ?? "gray"} />}
              color={statusColor[connection.status] ?? "gray"}
              variant="light"
            >
              {t(`bankConnections.status.${statusKey(connection.status)}`)}
            </Badge>
          )}
        </Table.Td>
        {editable && (
          <Table.Td ta="right">
            <Group gap="xs" justify="flex-end" wrap="nowrap">
              <Tooltip
                label={
                  blocker ? t(`bankConnections.importBlocked.${blocker}`) : t("bankSync.syncNow")
                }
              >
                <span>
                  <ActionIcon
                    variant="light"
                    aria-label={t("bankConnections.importNowBank", { bank: connection.aspspName })}
                    loading={sync.isPending}
                    disabled={blocker !== null || importingAll}
                    onClick={(e) => {
                      e.stopPropagation();
                      sync.mutate();
                    }}
                  >
                    <IconRefresh size={16} />
                  </ActionIcon>
                </span>
              </Tooltip>
              {connection.status !== "pending_authorization" && (
                <Button
                  size="compact-sm"
                  variant={active && !expiring ? "default" : "filled"}
                  {...(!active ? { color: "danger" } : expiring && { color: "warning" })}
                  loading={reauthorize.isPending}
                  onClick={(e) => {
                    e.stopPropagation();
                    reauthorize.mutate(connection.id);
                  }}
                >
                  {t("bankConnections.renewShort")}
                </Button>
              )}
            </Group>
          </Table.Td>
        )}
      </Table.Tr>
      {reauthorize.isError && (
        <Table.Tr>
          <Table.Td colSpan={columns}>
            <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
              {t("bankConnections.linkFailed")}
            </Alert>
          </Table.Td>
        </Table.Tr>
      )}
      {open && (
        <Table.Tr>
          <Table.Td colSpan={columns} p="md">
            <ConnectionDetails connection={connection} all={all} editable={editable} />
          </Table.Td>
        </Table.Tr>
      )}
    </>
  );
}

/** The configuration of a connection: mapping, schedule, Healthchecks, the latest runs. */
function ConnectionDetails({
  connection,
  all,
  editable,
}: {
  connection: BankConnection;
  all: BankConnection[];
  editable: boolean;
}) {
  const { t } = useTranslation();
  const { date } = useFormat();
  const workspaceId = useWorkspaceId();
  const [confirming, confirm] = useDisclosure(false);
  const queryClient = useQueryClient();

  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"].$delete({
        param: { workspaceId, connectionId: connection.id },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    onSuccess: async () => {
      confirm.close();
      await queryClient.invalidateQueries({ queryKey: bankRoot(workspaceId) });
    },
  });

  return (
    <Stack gap="md">
      {connection.validUntil && (
        <Text size="sm" c="dimmed">
          {connection.status === "active"
            ? t("bankConnections.validUntil", { date: date(connection.validUntil) })
            : t("bankConnections.expiredOn", { date: date(connection.validUntil) })}
        </Text>
      )}
      {connection.lastError && (
        <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
          {syncErrorText(connection.lastError, t)}
        </Alert>
      )}

      <MappingTable connection={connection} all={all} editable={editable} />
      <SettingsForm connection={connection} editable={editable} />
      {editable && (
        <Group>
          {connection.status === "active" && (
            <SyncNowButton workspaceId={workspaceId} connectionId={connection.id} />
          )}
          <Button variant="subtle" onClick={confirm.open}>
            {t("bankConnections.remove")}
          </Button>
        </Group>
      )}
      <Stack gap="xs">
        <Text fw={500}>{t("bankConnections.recentRuns")}</Text>
        <ImportHistory
          workspaceId={workspaceId}
          connectionId={connection.id}
          limit={3}
          title={t("bankConnections.historyTitle", { bank: connection.aspspName })}
        />
      </Stack>

      <Modal opened={confirming} onClose={confirm.close} title={t("bankConnections.removeTitle")}>
        <Stack>
          <Text>{t("bankConnections.removeBody", { bank: connection.aspspName })}</Text>
          {remove.isError && (
            <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
              {t("bankConnections.failed")}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={confirm.close}>
              {t("bankConnections.cancel")}
            </Button>
            <Button color="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t("bankConnections.remove")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function MappingTable({
  connection,
  all,
  editable,
}: {
  connection: BankConnection;
  all: BankConnection[];
  editable: boolean;
}) {
  const { t } = useTranslation();
  if (connection.bankAccounts.length === 0) return null;
  return (
    <Stack gap="xs">
      <Text fw={500}>{t("bankConnections.accounts")}</Text>
      <ScrollArea>
        <Table verticalSpacing="xs" miw={640}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t("bankConnections.bankAccount")}</Table.Th>
              <Table.Th>{t("bankConnections.mapTo")}</Table.Th>
              <Table.Th>{t("bankConnections.importFrom")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {connection.bankAccounts.map((bankAccount) => (
              <MappingRow
                key={bankAccount.id}
                connection={connection}
                bankAccount={bankAccount}
                mappedElsewhere={
                  new Set(
                    all
                      .flatMap((c) => c.bankAccounts)
                      .filter((b) => b.id !== bankAccount.id && b.accountId)
                      .map((b) => b.accountId),
                  )
                }
                editable={editable}
              />
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea>
    </Stack>
  );
}

type MapBody =
  | { accountId: string | null; importFrom?: string | null }
  | { create: { name: string; type: string }; importFrom?: string | null };

function MappingRow({
  connection,
  bankAccount,
  mappedElsewhere,
  editable,
}: {
  connection: BankConnection;
  bankAccount: BankAccountRow;
  mappedElsewhere: Set<string | null>;
  editable: boolean;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const accounts = useQuery(accountsQuery(workspaceId));
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState(bankAccount.name ?? bankAccount.iban ?? "");
  const [newType, setNewType] = useState("checking");
  const [importFrom, setImportFrom] = useState(bankAccount.importFrom ?? "");

  const save = useMutation({
    mutationFn: async (json: MapBody) => {
      const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"].accounts[
        ":bankAccountId"
      ].$put({
        param: { workspaceId, connectionId: connection.id, bankAccountId: bankAccount.id },
        // The server validates the body; the type here is the union of both shapes.
        json: json as never,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    onSuccess: async (_data, variables) => {
      setCreating(false);
      await queryClient.invalidateQueries({ queryKey: bankRoot(workspaceId) });
      if ("create" in variables) {
        await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "accounts"] });
      }
    },
  });

  // Reflect the server's default (suggestion) after mapping.
  useEffect(() => setImportFrom(bankAccount.importFrom ?? ""), [bankAccount.importFrom]);

  const options = [
    { value: IGNORE, label: t("bankConnections.ignore") },
    { value: NEW_ACCOUNT, label: t("bankConnections.createNew") },
    ...(accounts.data?.accounts ?? [])
      .filter((a) => a.id === bankAccount.accountId || !mappedElsewhere.has(a.id))
      .map((a) => ({ value: a.id, label: a.name })),
  ];

  const onSelect = (value: string | null) => {
    if (value === NEW_ACCOUNT) setCreating(true);
    else if (value === IGNORE) save.mutate({ accountId: null });
    else if (value) save.mutate({ accountId: value });
  };

  return (
    <Table.Tr opacity={bankAccount.vanishedAt ? 0.6 : 1}>
      <Table.Td>
        <Text size="sm">{bankAccount.name ?? bankAccount.iban}</Text>
        <Text size="xs" c="dimmed" ff="monospace">
          {bankAccount.iban}
        </Text>
        {bankAccount.vanishedAt && (
          <Badge leftSection={<StatusIcon status="warning" />} color="warning" size="xs">
            {t("bankConnections.vanished")}
          </Badge>
        )}
      </Table.Td>
      <Table.Td>
        <Stack gap="xs">
          <Select
            aria-label={t("bankConnections.mapTo")}
            data={options}
            value={creating ? NEW_ACCOUNT : (bankAccount.accountId ?? IGNORE)}
            onChange={onSelect}
            disabled={!editable || save.isPending}
            allowDeselect={false}
            searchable
          />
          {creating && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (newName.trim())
                  save.mutate({ create: { name: newName.trim(), type: newType } });
              }}
            >
              <Stack gap="xs">
                <TextInput
                  aria-label={t("bankConnections.newName")}
                  required
                  pattern=".*\S.*"
                  value={newName}
                  onChange={(e) => setNewName(e.currentTarget.value)}
                />
                <Select
                  aria-label={t("bankConnections.newType")}
                  data={ACCOUNT_TYPES.map((value) => ({
                    value,
                    label: t(`accounts.types.${value}`),
                  }))}
                  value={newType}
                  onChange={(v) => v && setNewType(v)}
                  allowDeselect={false}
                />
                <Group>
                  <Button size="xs" type="submit" loading={save.isPending}>
                    {t("bankConnections.create")}
                  </Button>
                  <Button size="xs" variant="subtle" onClick={() => setCreating(false)}>
                    {t("bankConnections.cancel")}
                  </Button>
                </Group>
              </Stack>
            </form>
          )}
          {save.isError && (
            <Text size="xs">
              <StatusIcon status="danger" />
              {t("bankConnections.mapFailed")}
            </Text>
          )}
        </Stack>
      </Table.Td>
      <Table.Td>
        {bankAccount.accountId ? (
          <Stack gap={2}>
            <TextInput
              type="date"
              aria-label={t("bankConnections.importFrom")}
              value={importFrom}
              disabled={!editable}
              onChange={(e) => setImportFrom(e.currentTarget.value)}
              onBlur={() => {
                if (importFrom !== (bankAccount.importFrom ?? "") && bankAccount.accountId) {
                  save.mutate({
                    accountId: bankAccount.accountId,
                    importFrom: importFrom || null,
                  });
                }
              }}
            />
            <Text size="xs" c="dimmed">
              {bankAccount.suggestedImportFrom
                ? t("bankConnections.suggestion", {
                    date: calendarDate(bankAccount.suggestedImportFrom),
                  })
                : t("bankConnections.fromBeginning")}
            </Text>
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            –
          </Text>
        )}
      </Table.Td>
    </Table.Tr>
  );
}

function SettingsForm({ connection, editable }: { connection: BankConnection; editable: boolean }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(connection.healthcheckUrl ?? "");
  const [pingResult, setPingResult] = useState<"ok" | "failed" | "rejected" | null>(null);

  const patch = useMutation({
    mutationFn: async (json: {
      syncSchedule?: (typeof SCHEDULES)[number];
      healthcheckUrl?: string | null;
    }) => {
      const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"].$patch({
        param: { workspaceId, connectionId: connection.id },
        json,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: bankRoot(workspaceId) }),
  });

  const ping = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.connections[":connectionId"][
        "test-ping"
      ].$post({ param: { workspaceId, connectionId: connection.id } });
      if (!res.ok) return setPingResult("failed");
      setPingResult((await res.json()).result);
    },
  });

  const saved = (connection.healthcheckUrl ?? "") === url.trim();

  return (
    <Stack gap="sm">
      <Select
        label={t("bankConnections.schedule")}
        description={t("bankConnections.scheduleHint")}
        data={SCHEDULES.map((value) => ({ value, label: t(`bankConnections.schedules.${value}`) }))}
        value={connection.syncSchedule}
        disabled={!editable || patch.isPending}
        allowDeselect={false}
        onChange={(value) =>
          value && patch.mutate({ syncSchedule: value as (typeof SCHEDULES)[number] })
        }
        maw={320}
      />
      {editable ? (
        <TextInput
          label={t("bankConnections.healthcheck")}
          description={t("bankConnections.healthcheckHint")}
          placeholder="https://hc-ping.com/…"
          value={url}
          onChange={(e) => {
            setUrl(e.currentTarget.value);
            setPingResult(null);
          }}
        />
      ) : (
        // The URL is a secret: only people who can edit it get to see it.
        <Text size="sm">
          {t("bankConnections.healthcheck")}:{" "}
          {connection.healthcheckConfigured
            ? t("bankConnections.healthcheckHidden")
            : t("bankConnections.healthcheckNone")}
        </Text>
      )}
      {editable && (
        <Group>
          <Button
            variant="subtle"
            loading={patch.isPending}
            onClick={() => {
              if (!saved) patch.mutate({ healthcheckUrl: url.trim() || null });
            }}
          >
            {t("bankConnections.save")}
          </Button>
          <Button
            variant="light"
            disabled={!saved || !connection.healthcheckUrl}
            loading={ping.isPending}
            onClick={() => ping.mutate()}
          >
            {t("bankConnections.testPing")}
          </Button>
          {pingResult === "ok" && (
            <Text>
              <StatusIcon status="success" /> {t("bankConnections.pingOk")}
            </Text>
          )}
          {pingResult === "failed" && (
            <Text>
              <StatusIcon status="danger" /> {t("bankConnections.pingFailed")}
            </Text>
          )}
          {pingResult === "rejected" && (
            <Text>
              <StatusIcon status="danger" /> {t("bankConnections.pingRejected")}
            </Text>
          )}
        </Group>
      )}
      {patch.isError && (
        <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
          {patch.error.message === "healthcheck_url_not_allowed"
            ? t("bankConnections.urlNotAllowed")
            : patch.error.message === "healthcheck_url_invalid"
              ? t("bankConnections.urlInvalid")
              : t("bankConnections.failed")}
        </Alert>
      )}
    </Stack>
  );
}
