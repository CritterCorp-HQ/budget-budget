import { ActionIcon, Menu } from "@mantine/core";
import { IconDots } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** The "…" menu at the end of a group or category row. `onOpen` runs when the menu opens. */
export function RowMenu({
  label,
  onOpen,
  children,
}: {
  label: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    // No focus return: "Umbenennen" mounts an autofocused input, and Mantine would move the focus
    // back to the "…" button once the menu has closed. That blur made InlineName cancel at once.
    // The button is no tab stop anyway.
    <Menu position="bottom-end" withinPortal returnFocus={false} {...(onOpen && { onOpen })}>
      <Menu.Target>
        {/* Not a tab stop: Tab should flow through the assigned fields. */}
        <ActionIcon
          variant="subtle"
          color="gray"
          tabIndex={-1}
          aria-label={t("categories.actions", { name: label })}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{children}</Menu.Dropdown>
    </Menu>
  );
}
