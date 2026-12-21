/** The header indicator (offline, pending entries, failed ones, sign-in needed) and the page notice. */
import { Alert, Badge, Tooltip } from "@mantine/core";
import { IconCloudOff } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { meQuery } from "../session.ts";
import { useQueue, useUserId } from "./hooks.ts";
import { useOnline } from "./network.ts";
import { entriesOf } from "./queue.ts";
import { useSyncStatus } from "./sync.ts";

/** Shown in the header while offline, while entries wait or failed, or when the session ended. */
export function OfflineStatus() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const online = useOnline();
  const userId = useUserId();
  const queue = useQueue();
  const sync = useSyncStatus();
  const entries = userId ? entriesOf(queue, userId) : [];
  const failed = entries.filter((e) => e.status === "failed");
  const pending = entries.length - failed.length;

  if (sync.needsSignIn) {
    return (
      <Tooltip label={t("offline.status.signInHint")}>
        <Link
          to="/login"
          style={{ textDecoration: "none", maxWidth: "42vw" }}
          // The session is over: make the login page ask the server instead of trusting a recent answer.
          onClick={() => void client.invalidateQueries({ queryKey: meQuery.queryKey })}
        >
          <Badge color="warning" style={{ cursor: "pointer" }}>
            {t("offline.status.signIn")}
          </Badge>
        </Link>
      </Tooltip>
    );
  }
  if (online && entries.length === 0) return null;

  const parts = [
    ...(online ? [] : [t("offline.status.offline")]),
    ...(pending > 0 ? [t("offline.status.pending", { count: pending })] : []),
    ...(failed.length > 0 ? [t("offline.status.failed", { count: failed.length })] : []),
  ];
  // Where to look: the first entry that failed, else the first one waiting.
  const target = failed[0] ?? entries[0];
  const color = failed.length > 0 ? "danger" : online ? "info" : "warning";
  const common = {
    color,
    variant: "compact",
    role: "status",
    style: { maxWidth: "42vw" },
    ...(!online && { leftSection: <IconCloudOff size={12} /> }),
  } as const;
  const text = parts.join(" · ");
  if (!target) return <Badge {...common}>{text}</Badge>;
  return (
    <Link
      to="/workspaces/$workspaceId/accounts/$accountId"
      params={{ workspaceId: target.workspaceId, accountId: target.input.accountId }}
      style={{ textDecoration: "none", maxWidth: "42vw" }}
    >
      <Badge {...common} style={{ cursor: "pointer", maxWidth: "42vw" }}>
        {text}
      </Badge>
    </Link>
  );
}

/** On a page that needs the server: say so instead of spinning for ever. */
export function OfflineNotice({ kind }: { kind: "cannotLoad" | "offline" }) {
  const { t } = useTranslation();
  return (
    <Alert color="gray" icon={<IconCloudOff size={16} />} role="status">
      {t(`offline.notice.${kind}`)}
    </Alert>
  );
}
