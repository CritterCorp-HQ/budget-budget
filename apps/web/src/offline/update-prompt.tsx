/**
 * Registers the service worker (production builds only) and offers a new version instead of
 * swapping it in silently: a reload while somebody fills in the entry form would throw that away.
 */

import { registerSW } from "virtual:pwa-register";
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { i18next } from "../i18n/index.ts";

const UPDATE_CHECK_MS = 60 * 60 * 1000;

export function registerServiceWorker() {
  const update = registerSW({
    onNeedRefresh() {
      notifications.show({
        id: "pwa-update",
        autoClose: false,
        message: (
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm">{i18next.t("offline.update.message")}</Text>
            <Button size="compact-sm" onClick={() => void update(true)}>
              {i18next.t("offline.update.reload")}
            </Button>
          </Group>
        ),
      });
    },
    onRegisteredSW(_url, registration) {
      // An installed app can stay open for days; the browser only looks on navigation.
      if (registration) setInterval(() => void registration.update(), UPDATE_CHECK_MS);
    },
  });
}
