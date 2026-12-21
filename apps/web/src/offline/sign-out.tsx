/** Signing out deletes the queue of the device, so entries not sent yet need a warning first. */
import { Alert, Button, Group, Modal } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StatusIcon } from "../routes/settings-status.tsx";
import { useQueue, useUserId } from "./hooks.ts";
import { entriesOf } from "./queue.ts";

/**
 * `request` signs out via `run`, after asking when entries of the user are still in the queue
 * (waiting or failed: either way they are lost); render `dialog` somewhere in the page.
 */
export function useGuardedSignOut(run: () => Promise<void> | void) {
  const { t } = useTranslation();
  const userId = useUserId();
  const queue = useQueue();
  const [asking, setAsking] = useState(false);
  const count = userId ? entriesOf(queue, userId).length : 0;

  const request = () => {
    if (count > 0) setAsking(true);
    else void run();
  };
  const dialog = (
    <Modal
      opened={asking}
      onClose={() => setAsking(false)}
      title={t("offline.signOut.title")}
      centered
    >
      <Alert color="warning" icon={<StatusIcon status="warning" size={18} />}>
        {t("offline.signOut.message", { count })}
      </Alert>
      <Group justify="flex-end" mt="lg">
        <Button variant="subtle" onClick={() => setAsking(false)}>
          {t("offline.signOut.cancel")}
        </Button>
        <Button
          color="danger"
          onClick={() => {
            setAsking(false);
            void run();
          }}
        >
          {t("offline.signOut.confirm")}
        </Button>
      </Group>
    </Modal>
  );
  return { request, dialog };
}
