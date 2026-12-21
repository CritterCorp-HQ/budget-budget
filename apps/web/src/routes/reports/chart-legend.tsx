import { Box, Group, getThemeColor, Text, useMantineTheme } from "@mantine/core";

/** Chart legend below the plot that wraps and grows with the card (the built-in one has a fixed height). */
export function ChartLegend({ items }: { items: { label: string; color: string }[] }) {
  const theme = useMantineTheme();
  return (
    <Group gap="md" mt="sm" justify="center" role="list">
      {items.map((item) => (
        <Group key={item.label} gap={6} wrap="nowrap" role="listitem">
          <Box
            aria-hidden
            w={12}
            h={12}
            style={{ background: getThemeColor(item.color, theme), borderRadius: 2 }}
          />
          <Text size="sm">{item.label}</Text>
        </Group>
      ))}
    </Group>
  );
}
