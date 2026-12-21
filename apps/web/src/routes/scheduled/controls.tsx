/** Shared by the register and the "Wiederkehrend" page: actions on one scheduled transaction. */
import { ActionIcon, Alert, Button, Group, Modal, Stack, Text, Tooltip } from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconPencil,
  IconPlayerSkipForward,
  IconTrash,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { type ScheduleRow, useScheduledMutations } from "./queries.ts";
import { ScheduleDialog } from "./schedule-dialog.tsx";

/** How a schedule looks from the account whose register shows it (the other side of a transfer flips). */
export function scheduleView(schedule: ScheduleRow, viewAccountId: string | undefined) {
  const flipped =
    viewAccountId !== undefined &&
    schedule.accountId !== viewAccountId &&
    schedule.transferAccountId === viewAccountId;
  return {
    amount: flipped ? -schedule.amount : schedule.amount,
    accountName: flipped ? (schedule.transferAccountName ?? "") : schedule.accountName,
    otherAccountName: schedule.transferAccountId
      ? flipped
        ? schedule.accountName
        : schedule.transferAccountName
      : null,
  };
}

export function useScheduleControls(
  workspaceId: string,
  currency: string,
  defaultAccountId?: string,
) {
  const { t } = useTranslation();
  const mutations = useScheduledMutations(workspaceId);
  // `"new"`: adding, a schedule: editing it.
  const [editing, setEditing] = useState<ScheduleRow | "new" | null>(null);
  const [deleting, setDeleting] = useState<ScheduleRow | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const attempt = (action: Promise<unknown>) => {
    setProblem(null);
    action.catch(() => setProblem(t("scheduled.actionFailed")));
  };

  const buttons = (schedule: ScheduleRow, canEdit: boolean): ReactNode =>
    canEdit && (
      <Group gap={0} wrap="nowrap" data-row-actions>
        <Tooltip label={t("scheduled.enterNow")}>
          <ActionIcon
            variant="subtle"
            aria-label={t("scheduled.enterNow")}
            loading={mutations.enterNow.isPending && mutations.enterNow.variables === schedule.id}
            onClick={() => attempt(mutations.enterNow.mutateAsync(schedule.id))}
          >
            <IconCheck size={16} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t("scheduled.skip")}>
          <ActionIcon
            variant="subtle"
            aria-label={t("scheduled.skip")}
            loading={mutations.skip.isPending && mutations.skip.variables === schedule.id}
            onClick={() => attempt(mutations.skip.mutateAsync(schedule.id))}
          >
            <IconPlayerSkipForward size={16} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t("transactions.edit")}>
          <ActionIcon
            variant="subtle"
            aria-label={t("transactions.edit")}
            onClick={() => setEditing(schedule)}
          >
            <IconPencil size={16} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t("transactions.delete")}>
          <ActionIcon
            variant="subtle"
            aria-label={t("transactions.delete")}
            onClick={() => setDeleting(schedule)}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
    );

  const dialogs = (
    <>
      {problem && (
        <Alert
          icon={<IconAlertTriangle size={18} />}
          color="danger"
          withCloseButton
          onClose={() => setProblem(null)}
        >
          {problem}
        </Alert>
      )}
      {editing !== null && (
        <ScheduleDialog
          key={editing === "new" ? "new" : editing.id}
          workspaceId={workspaceId}
          currency={currency}
          schedule={editing === "new" ? undefined : editing}
          defaultAccountId={defaultAccountId}
          onClose={() => setEditing(null)}
        />
      )}
      <Modal
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t("scheduled.deleteTitle")}
      >
        <Stack>
          <Text size="sm">{t("scheduled.deleteBody")}</Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setDeleting(null)}>
              {t("transactions.cancel")}
            </Button>
            <Button
              color="danger"
              loading={mutations.remove.isPending}
              onClick={async () => {
                if (!deleting) return;
                try {
                  await mutations.remove.mutateAsync(deleting.id);
                } catch {
                  // Already deleted elsewhere: it is gone either way, the list reloads.
                }
                setDeleting(null);
              }}
            >
              {t("transactions.delete")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );

  return { buttons, dialogs, add: () => setEditing("new") };
}
