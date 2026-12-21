import { IconAlertTriangle, IconCheck, IconCircleX, IconInfoCircle } from "@tabler/icons-react";

export function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  const Icon =
    status === "danger"
      ? IconCircleX
      : status === "warning"
        ? IconAlertTriangle
        : status === "success"
          ? IconCheck
          : IconInfoCircle;
  return <Icon aria-hidden size={size} color="var(--cc-ink)" />;
}
