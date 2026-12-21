import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  List,
  Loader,
  Modal,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { meQuery } from "../session.ts";
import styles from "./settings.module.css";
import { SettingsPage } from "./settings-page.tsx";
import { StatusIcon } from "./settings-status.tsx";

const usersKey = ["admin", "users"] as const;

interface AdminUser {
  id: string;
  name: string;
  email: string;
  instanceRole: "owner" | "member";
  twoFactorEnabled: boolean;
  createdAt: string;
  disabledAt: string | null;
  lastActiveAt: string | null;
  workspaces: {
    name: string;
    role: "owner" | "editor" | "viewer";
    members: number;
    owners: number;
  }[];
}

type Dialog = { kind: "disable" | "delete"; user: AdminUser } | null;

/** The workspaces that decide what deleting the account means (same rule as the server, ADR 0024). */
function workspacesOf(user: AdminUser) {
  const lastOwnerOf = user.workspaces.filter((b) => b.role === "owner" && b.owners <= 1);
  return {
    shared: lastOwnerOf.filter((b) => b.members > 1),
    alone: lastOwnerOf.filter((b) => b.members <= 1),
  };
}

/** User management of the instance owner (ADR 0024): disable, re-enable and delete accounts. */
export function UsersPage() {
  const { t } = useTranslation();
  const { dateTime, date } = useFormat();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [dialog, setDialog] = useState<Dialog>(null);

  const users = useQuery({
    queryKey: usersKey,
    queryFn: async () => {
      const res = await api.admin.users.$get();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as AdminUser[];
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: usersKey });

  /** Turns the server's answer into a message for the user. */
  const failure = async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const key = `users.errors.${body.error}`;
    return new Error(body.error ? t(key, { defaultValue: t("users.failed") }) : t("users.failed"));
  };

  const setDisabled = useMutation({
    mutationFn: async ({ id, disabled }: { id: string; disabled: boolean }) => {
      const res = disabled
        ? await api.admin.users[":id"].disable.$post({ param: { id } })
        : await api.admin.users[":id"].enable.$post({ param: { id } });
      if (!res.ok) throw await failure(res);
    },
    onSuccess: () => setDialog(null),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async ({
      id,
      deleteOwnWorkspaces,
    }: {
      id: string;
      deleteOwnWorkspaces: boolean;
    }) => {
      const res = await api.admin.users[":id"].$delete({
        param: { id },
        query: deleteOwnWorkspaces ? { deleteOwnWorkspaces: "true" } : {},
      });
      if (!res.ok) throw await failure(res);
    },
    onSuccess: () => setDialog(null),
    onSettled: refresh,
  });

  const error = setDisabled.error ?? remove.error;

  return (
    <SettingsPage wide>
      <Title order={2}>{t("users.title")}</Title>
      <Text c="dimmed">{t("users.intro")}</Text>

      {error && !dialog && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error.message}
        </Alert>
      )}

      {users.isPending ? (
        <Loader size="sm" />
      ) : users.isError ? (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {t("users.loadFailed")}
        </Alert>
      ) : (
        <Table.ScrollContainer minWidth={0} type="native">
          <Table verticalSpacing="xs" className={styles.stackTable}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("users.name")}</Table.Th>
                <Table.Th>{t("users.twoFactor")}</Table.Th>
                <Table.Th>{t("users.created")}</Table.Th>
                <Table.Th>{t("users.lastActive")}</Table.Th>
                <Table.Th>{t("users.workspaces")}</Table.Th>
                <Table.Th>{t("users.status")}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {users.data.map((user) => {
                const isOwner = user.instanceRole === "owner";
                const isMe = user.id === me.data?.user.id;
                return (
                  <Table.Tr key={user.id}>
                    <Table.Td>
                      <Group gap="xs">
                        <Text fw={600}>{user.name}</Text>
                        {isMe && (
                          <Text span c="dimmed" size="sm">
                            ({t("users.you")})
                          </Text>
                        )}
                        {isOwner && (
                          <Badge className={styles.badge} variant="light" color="gray" size="sm">
                            {t("users.instanceOwner")}
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" c="dimmed">
                        {user.email}
                      </Text>
                    </Table.Td>
                    <Table.Td data-label={t("users.twoFactor")}>
                      <Badge
                        className={styles.badge}
                        size="sm"
                        leftSection={
                          <StatusIcon status={user.twoFactorEnabled ? "success" : "gray"} />
                        }
                        color={user.twoFactorEnabled ? "success" : "gray"}
                        variant="light"
                      >
                        {user.twoFactorEnabled ? t("users.twoFactorOn") : t("users.twoFactorOff")}
                      </Badge>
                    </Table.Td>
                    <Table.Td data-label={t("users.created")}>{date(user.createdAt)}</Table.Td>
                    <Table.Td data-label={t("users.lastActive")}>
                      {user.lastActiveAt ? dateTime(user.lastActiveAt) : t("users.never")}
                    </Table.Td>
                    <Table.Td data-label={t("users.workspaces")}>
                      {user.workspaces.length === 0 ? (
                        <Text size="sm" c="dimmed">
                          {t("users.noWorkspaces")}
                        </Text>
                      ) : (
                        <Stack gap={0}>
                          {user.workspaces.map((b) => (
                            <Text key={`${b.name}-${b.role}`} size="sm">
                              {b.name}{" "}
                              <Text span c="dimmed">
                                ({t(`roles.${b.role}`)})
                              </Text>
                            </Text>
                          ))}
                        </Stack>
                      )}
                    </Table.Td>
                    <Table.Td data-label={t("users.status")}>
                      <Badge
                        className={styles.badge}
                        size="sm"
                        leftSection={<StatusIcon status={user.disabledAt ? "danger" : "success"} />}
                        color={user.disabledAt ? "danger" : "success"}
                        variant="light"
                      >
                        {user.disabledAt ? t("users.disabled") : t("users.active")}
                      </Badge>
                    </Table.Td>
                    <Table.Td className={styles.cellActions}>
                      {!isOwner && (
                        <Group gap="xs" justify="flex-end" wrap="nowrap">
                          {user.disabledAt ? (
                            <Button
                              size="xs"
                              variant="subtle"
                              loading={
                                setDisabled.isPending && setDisabled.variables?.id === user.id
                              }
                              onClick={() => setDisabled.mutate({ id: user.id, disabled: false })}
                            >
                              {t("users.enable")}
                            </Button>
                          ) : (
                            <Button
                              size="xs"
                              variant="subtle"
                              onClick={() => {
                                setDisabled.reset();
                                setDialog({ kind: "disable", user });
                              }}
                            >
                              {t("users.disable")}
                            </Button>
                          )}
                          <Button
                            size="xs"
                            variant="subtle"
                            onClick={() => {
                              remove.reset();
                              setDialog({ kind: "delete", user });
                            }}
                          >
                            {t("users.delete")}
                          </Button>
                        </Group>
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {dialog?.kind === "disable" && (
        <Modal
          opened
          onClose={() => setDialog(null)}
          title={t("users.disableTitle", { name: dialog.user.name })}
        >
          <Stack>
            <Text size="sm">{t("users.disableBody", { name: dialog.user.name })}</Text>
            {setDisabled.error && <Failure message={setDisabled.error.message} />}
            <Group justify="flex-end">
              <Button variant="subtle" onClick={() => setDialog(null)}>
                {t("users.cancel")}
              </Button>
              <Button
                color="danger"
                loading={setDisabled.isPending}
                onClick={() => setDisabled.mutate({ id: dialog.user.id, disabled: true })}
              >
                {t("users.disable")}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}

      {dialog?.kind === "delete" && (
        <DeleteDialog
          user={dialog.user}
          pending={remove.isPending}
          error={remove.error?.message}
          onCancel={() => setDialog(null)}
          onDelete={(deleteOwnWorkspaces) =>
            remove.mutate({ id: dialog.user.id, deleteOwnWorkspaces })
          }
        />
      )}
    </SettingsPage>
  );
}

function Failure({ message }: { message: string }) {
  return (
    <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
      {message}
    </Alert>
  );
}

function DeleteDialog({
  user,
  pending,
  error,
  onCancel,
  onDelete,
}: {
  user: AdminUser;
  pending: boolean;
  error: string | undefined;
  onCancel: () => void;
  onDelete: (deleteOwnWorkspaces: boolean) => void;
}) {
  const { t } = useTranslation();
  const { shared, alone } = workspacesOf(user);
  const [confirmed, setConfirmed] = useState(false);
  const blocked = shared.length > 0;
  const workspaceList = (list: typeof shared) => (
    <List size="sm">
      {list.map((b) => (
        <List.Item key={b.name}>
          {b.name} ({t("users.membersCount", { count: b.members })})
        </List.Item>
      ))}
    </List>
  );

  return (
    <Modal opened onClose={onCancel} title={t("users.deleteTitle", { name: user.name })}>
      <Stack>
        {blocked ? (
          <>
            <Text size="sm">{t("users.deleteBlocked", { name: user.name })}</Text>
            {workspaceList(shared)}
          </>
        ) : (
          <>
            <Text size="sm">{t("users.deleteBody", { name: user.name })}</Text>
            {alone.length > 0 && (
              <>
                <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
                  {t("users.deleteOwnWorkspaces", { name: user.name })}
                </Alert>
                {workspaceList(alone)}
                <Checkbox
                  label={t("users.deleteOwnWorkspacesConfirm")}
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.currentTarget.checked)}
                />
              </>
            )}
          </>
        )}
        {error && <Failure message={error} />}
        <Group justify="flex-end">
          <Button variant="subtle" onClick={onCancel}>
            {t("users.cancel")}
          </Button>
          <Button
            color="danger"
            disabled={blocked || (alone.length > 0 && !confirmed)}
            loading={pending}
            onClick={() => onDelete(alone.length > 0)}
          >
            {t("users.delete")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
