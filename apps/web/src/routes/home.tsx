import { Badge, Container, Stack, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api.ts";

export function HomePage() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: async () => (await api.health.$get()).json(),
  });

  return (
    <Container size="sm" py="xl">
      <Stack align="center" gap="sm" ta="center">
        <Title order={1}>Budget Budget</Title>
        <Text c="dimmed">Mushroom, mushroom.</Text>
        {health.isPending && <Badge color="gray">Verbinde mit dem Server …</Badge>}
        {health.isError && <Badge color="red">Server nicht erreichbar</Badge>}
        {health.data && (
          <Badge color={health.data.status === "ok" ? "teal" : "orange"} variant="light">
            Server {health.data.status} · {health.data.version}
          </Badge>
        )}
      </Stack>
    </Container>
  );
}
