import { type NotificationData, notifications } from "@mantine/notifications";
import { type Status, StatusIcon } from "./status-icon.tsx";

export function notify({
  color = "info",
  ...data
}: Omit<NotificationData, "color" | "icon"> & { color?: Status }) {
  return notifications.show({ ...data, color, icon: <StatusIcon status={color} size={18} /> });
}
