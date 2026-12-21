import { Container, Stack } from "@mantine/core";
import type { ReactNode } from "react";

export function SettingsPage({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <Container size="lg" py="md" px={0}>
      <Stack gap="lg" maw={wide ? undefined : 640} mx="auto">
        {children}
      </Stack>
    </Container>
  );
}
