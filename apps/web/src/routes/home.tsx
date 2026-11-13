import { Badge, Container, Stack, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";

export function HomePage() {
  const { t } = useTranslation();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: async () => (await api.health.$get()).json(),
  });

  return (
    <Container size="sm" py="xl">
      <Stack align="center" gap="sm" ta="center">
        <Title order={1}>{t("common.appName")}</Title>
        <Text c="dimmed">{t("common.tagline")}</Text>
        {health.isPending && <Badge color="gray">{t("home.connecting")}</Badge>}
        {health.isError && <Badge color="red">{t("home.unreachable")}</Badge>}
        {health.data && (
          <Badge color={health.data.status === "ok" ? "teal" : "orange"} variant="light">
            {t("home.serverStatus", { status: health.data.status, version: health.data.version })}
          </Badge>
        )}
      </Stack>
    </Container>
  );
}
