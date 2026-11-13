/**
 * Shared drag-and-drop pieces (dnd-kit, ADR 0008): sensors, localized screen-reader texts and the
 * drag handle. Dragging only starts at the handle, so scrolling a list by touch never drags.
 */
import {
  type Announcements,
  KeyboardSensor,
  PointerSensor,
  type ScreenReaderInstructions,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ActionIcon } from "@mantine/core";
import { IconGripVertical } from "@tabler/icons-react";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

/** Pointer (mouse, touch, pen) after a few pixels of movement, plus keyboard. */
export function useDragSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
}

export interface Placement {
  name: string;
  /** 1-based. */
  position: number;
  count: number;
}

/** Screen-reader instructions and announcements in the UI language. */
export function useDragAccessibility(describe: (id: UniqueIdentifier) => Placement | null) {
  const { t } = useTranslation();
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const d = describe(active.id);
      return d ? t("dnd.picked", { name: d.name }) : undefined;
    },
    onDragOver: ({ active, over }) => {
      const d = over ? describe(active.id) : null;
      return d ? t("dnd.over", { ...d }) : undefined;
    },
    onDragEnd: ({ active, over }) => {
      const d = over ? describe(active.id) : null;
      return d ? t("dnd.dropped", { ...d }) : undefined;
    },
    onDragCancel: ({ active }) => {
      const d = describe(active.id);
      return d ? t("dnd.cancelled", { name: d.name }) : undefined;
    },
  };
  const screenReaderInstructions: ScreenReaderInstructions = { draggable: t("dnd.instructions") };
  return { announcements, screenReaderInstructions };
}

/** `useSortable` for a row or section, with the style to put on its element. */
export function useSortableItem(id: string, kind: string, disabled: boolean) {
  const s = useSortable({ id, data: { kind }, disabled });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(s.transform),
    transition: s.transition,
    ...(s.isDragging && { opacity: 0.35 }),
  };
  return { ref: s.setNodeRef, style, handle: s };
}

type Handle = Pick<
  ReturnType<typeof useSortable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

/**
 * The grip that starts a drag. `tabStop: false` keeps it out of the Tab order (the budget grid's
 * amount fields must stay Tab-navigable); it can still be focused by click or assistive tech.
 */
export function DragHandle({
  handle,
  label,
  tabStop = true,
}: {
  handle: Handle;
  label: string;
  tabStop?: boolean;
}) {
  return (
    <ActionIcon
      ref={handle.setActivatorNodeRef}
      variant="subtle"
      color="gray"
      size={32}
      aria-label={label}
      {...handle.attributes}
      {...handle.listeners}
      {...(!tabStop && { tabIndex: -1 })}
      // `touch-action: none` makes touch drags start here instead of scrolling the page.
      style={{ touchAction: "none", cursor: "grab", flexShrink: 0 }}
    >
      <IconGripVertical size={16} />
    </ActionIcon>
  );
}
