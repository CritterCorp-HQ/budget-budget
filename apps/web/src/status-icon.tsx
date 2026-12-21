import { IconAlertTriangle, IconCheck, IconCircleX, IconInfoCircle } from "@tabler/icons-react";

/** The ink icon that pairs with each status role (ADR 0101), in notifications and on pages. */
export const statusIcons = {
  success: IconCheck,
  warning: IconAlertTriangle,
  danger: IconCircleX,
  info: IconInfoCircle,
};
export type Status = keyof typeof statusIcons;

export function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  const Icon = statusIcons[status as Status] ?? IconInfoCircle;
  return <Icon aria-hidden size={size} color="var(--cc-ink)" />;
}
