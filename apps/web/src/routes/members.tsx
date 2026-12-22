import {
  ActionIcon,
  Alert,
  Button,
  Card,
  CopyButton,
  Group,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { meQuery } from "../session.ts";
import { StatusIcon } from "../status-icon.tsx";
import styles from "./settings.module.css";
import { useCurrentWorkspace, useWorkspaceId } from "./workspaces.tsx";

type Role = "owner" | "editor" | "viewer";
const ROLES: Role[] = ["owner", "editor", "viewer"];
const INVITATION_DAYS = 7;

export function MembersPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const workspace = useCurrentWorkspace();
  const me = useQuery(meQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isOwner = workspace?.role === "owner";
  const myId = me.data?.user.id;

  const members = useQuery({
    queryKey: ["workspaces", workspaceId, "members"],
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"].members.$get({ param: { workspaceId } });
      if (!res.ok) throw new Error(t("members.failed"));
      return res.json();
    },
  });
  // Removing or demoting an owner also withdraws their open invitations.
  const refreshMembers = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "members"] }),
      queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "invitations"] }),
    ]);

  const changeRole = useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: Role }) => {
      const res = await api.workspaces[":workspaceId"].members[":userId"].$patch({
        param: { workspaceId, userId },
        json: { role },
      });
      if (res.status === 409) throw new Error(t("members.lastOwner"));
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSettled: async () => {
      await refreshMembers();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const removeMember = useMutation({
    mutationFn: async (userId: string) => {
      const res = await api.workspaces[":workspaceId"].members[":userId"].$delete({
        param: { workspaceId, userId },
      });
      if (res.status === 409) throw new Error(t("members.lastOwner"));
      if (!res.ok) throw new Error(t("members.failed"));
      return userId;
    },
    onSuccess: async (userId) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      if (userId === myId) await navigate({ to: "/workspaces" });
      else await refreshMembers();
    },
  });

  const error = changeRole.error ?? removeMember.error;

  return (
    <Stack gap="lg">
      <Title order={3}>{t("members.title")}</Title>
      {error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error.message}
        </Alert>
      )}
      <Table.ScrollContainer minWidth={0} type="native">
        <Table verticalSpacing="xs" className={styles.stackTable}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t("members.name")}</Table.Th>
              <Table.Th>{t("members.email")}</Table.Th>
              <Table.Th>{t("members.role")}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {members.data?.map((member) => {
              const isMe = member.userId === myId;
              return (
                <Table.Tr key={member.userId}>
                  <Table.Td>
                    {member.name}
                    {isMe && (
                      <Text span c="dimmed" size="sm">
                        {" "}
                        ({t("members.you")})
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td data-label={t("members.email")}>{member.email}</Table.Td>
                  <Table.Td data-label={t("members.role")}>
                    {isOwner ? (
                      <Select
                        w={160}
                        allowDeselect={false}
                        aria-label={t("members.role")}
                        data={ROLES.map((r) => ({ value: r, label: t(`roles.${r}`) }))}
                        value={member.role}
                        onChange={(role) =>
                          role && changeRole.mutate({ userId: member.userId, role: role as Role })
                        }
                      />
                    ) : (
                      t(`roles.${member.role}`)
                    )}
                  </Table.Td>
                  <Table.Td ta="right" className={styles.cellActions}>
                    {(isOwner || isMe) && (
                      <Tooltip label={isMe ? t("members.leave") : t("members.remove")}>
                        <ActionIcon
                          variant="subtle"
                          color="danger"
                          aria-label={isMe ? t("members.leave") : t("members.remove")}
                          loading={
                            removeMember.isPending && removeMember.variables === member.userId
                          }
                          onClick={() => removeMember.mutate(member.userId)}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>

      {isOwner && <Invitations workspaceId={workspaceId} />}
    </Stack>
  );
}

function Invitations({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { date } = useFormat();
  const queryClient = useQueryClient();
  const [role, setRole] = useState<Role>("editor");
  const [email, setEmail] = useState("");

  const key = ["workspaces", workspaceId, "invitations"];
  const pending = useQuery({
    queryKey: key,
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"].invitations.$get({ param: { workspaceId } });
      if (!res.ok) throw new Error(t("members.failed"));
      return res.json();
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].invitations.$post({
        param: { workspaceId },
        json: { role, ...(email.trim() && { email: email.trim() }) },
      });
      if (!res.ok) throw new Error(t("members.failed"));
      return res.json();
    },
    onSuccess: async () => {
      setEmail("");
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const revoke = useMutation({
    mutationFn: async (invitationId: string) => {
      const res = await api.workspaces[":workspaceId"].invitations[":invitationId"].$delete({
        param: { workspaceId, invitationId },
      });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <div>
          <Title order={4}>{t("members.invitations")}</Title>
          <Text size="sm" c="dimmed">
            {t("members.invitationsIntro", { days: INVITATION_DAYS })}
          </Text>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Group align="flex-end">
            <Select
              label={t("members.inviteRole")}
              w={160}
              allowDeselect={false}
              description={t(`roleHints.${role}`)}
              data={ROLES.map((r) => ({ value: r, label: t(`roles.${r}`) }))}
              value={role}
              onChange={(value) => value && setRole(value as Role)}
            />
            <TextInput
              label={t("members.inviteEmail")}
              description={t("members.inviteEmailHint")}
              type="email"
              style={{ flex: 1, minWidth: 220 }}
              value={email}
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
            <Button type="submit" loading={create.isPending}>
              {t("members.createInvite")}
            </Button>
          </Group>
        </form>
        {create.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {create.error.message}
          </Alert>
        )}

        {create.data && (
          <Alert
            icon={<StatusIcon size={18} status="success" />}
            color="success"
            title={t("members.linkReady", { role: t(`roles.${create.data.role}`) })}
          >
            <Group wrap="nowrap" gap="xs">
              <TextInput
                readOnly
                aria-label={t("members.linkReady", { role: t(`roles.${create.data.role}`) })}
                value={create.data.url}
                onFocus={(e) => e.currentTarget.select()}
                style={{ flex: 1 }}
              />
              <CopyButton value={create.data.url}>
                {({ copied, copy }) => (
                  <Button
                    variant="subtle"
                    onClick={copy}
                    leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                  >
                    {copied ? t("members.copied") : t("members.copy")}
                  </Button>
                )}
              </CopyButton>
            </Group>
          </Alert>
        )}

        <div>
          <Text fw={600} size="sm" mb={4}>
            {t("members.pending")}
          </Text>
          {pending.data?.length === 0 && (
            <Text size="sm" c="dimmed">
              {t("members.noPending")}
            </Text>
          )}
          <Stack gap="xs">
            {pending.data?.map((invitation) => (
              <Group key={invitation.id} justify="space-between">
                <Text size="sm">
                  {t(`roles.${invitation.role}`)} · {invitation.email ?? t("members.anyEmail")} ·{" "}
                  {t("members.validUntil", { date: date(invitation.expiresAt) })} ·{" "}
                  {t("members.invitedBy", { name: invitation.createdByName })}
                </Text>
                <Button
                  size="compact-sm"
                  variant="subtle"
                  color="danger"
                  loading={revoke.isPending && revoke.variables === invitation.id}
                  onClick={() => revoke.mutate(invitation.id)}
                >
                  {t("members.revoke")}
                </Button>
              </Group>
            ))}
          </Stack>
        </div>
      </Stack>
    </Card>
  );
}
