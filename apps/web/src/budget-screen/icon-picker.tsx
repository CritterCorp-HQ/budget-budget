import { isCategoryIcon } from "@budget-budget/core";
import { ActionIcon, Button, Popover, SimpleGrid, Stack, TextInput } from "@mantine/core";
import { IconMoodPlus } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** Common budgeting emojis; anything else can be typed or pasted (the OS emoji keyboard works). */
export const COMMON_ICONS = [
  "🏠",
  "💡",
  "🔥",
  "💧",
  "📱",
  "🌐",
  "📺",
  "🛒",
  "🍽️",
  "☕",
  "🍺",
  "🚗",
  "⛽",
  "🚌",
  "🚲",
  "✈️",
  "🏖️",
  "🎬",
  "🎮",
  "🎵",
  "📚",
  "🎓",
  "👕",
  "💇",
  "💊",
  "🏥",
  "🦷",
  "🐕",
  "🐈",
  "👶",
  "🎁",
  "🎂",
  "💐",
  "🧹",
  "🔧",
  "🛡️",
  "🧾",
  "💳",
  "🏦",
  "💰",
  "🐷",
  "📈",
] as const;

/**
 * A small button in front of a category name that shows its icon (or an add-emoji symbol) and opens
 * a popover: a text field for any emoji, a grid of common ones and a button to remove the icon.
 */
export function IconPicker({
  icon,
  name,
  onChange,
}: {
  icon: string | null;
  name: string;
  onChange: (icon: string | null) => void;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const [text, setText] = useState("");

  const choose = (next: string | null) => {
    setOpened(false);
    setText("");
    if (next !== icon) onChange(next);
  };

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      withArrow
      withinPortal
      trapFocus
    >
      <Popover.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={t("categories.icon.change", { name })}
          onClick={() => setOpened((o) => !o)}
        >
          {icon ? (
            <span style={{ fontSize: "1rem", lineHeight: 1 }}>{icon}</span>
          ) : (
            <IconMoodPlus size={16} />
          )}
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs" w={248}>
          <TextInput
            size="xs"
            data-autofocus
            label={t("categories.icon.input")}
            placeholder={t("categories.icon.placeholder")}
            value={text}
            onChange={(e) => {
              const value = e.currentTarget.value.trim();
              // A whole emoji (typed, pasted or from the OS keyboard) is taken right away.
              if (isCategoryIcon(value)) choose(value);
              else setText(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpened(false);
            }}
          />
          <SimpleGrid cols={7} spacing={2} verticalSpacing={2}>
            {COMMON_ICONS.map((emoji) => (
              <ActionIcon
                key={emoji}
                variant={emoji === icon ? "light" : "subtle"}
                color="gray"
                size="md"
                aria-label={emoji}
                onClick={() => choose(emoji)}
              >
                <span style={{ fontSize: "1.1rem", lineHeight: 1 }}>{emoji}</span>
              </ActionIcon>
            ))}
          </SimpleGrid>
          {icon && (
            <Button variant="default" size="xs" onClick={() => choose(null)}>
              {t("categories.icon.remove")}
            </Button>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
