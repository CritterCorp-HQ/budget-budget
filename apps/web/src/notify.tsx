import { type NotificationData, notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconCheck, IconCircleX, IconInfoCircle } from "@tabler/icons-react";

const icons = {
  success: IconCheck,
  warning: IconAlertTriangle,
  danger: IconCircleX,
  info: IconInfoCircle,
};

export function notify({
  color = "info",
  ...data
}: Omit<NotificationData, "color" | "icon"> & { color?: keyof typeof icons }) {
  const Icon = icons[color];
  return notifications.show({ ...data, color, icon: <Icon size={18} /> });
}
