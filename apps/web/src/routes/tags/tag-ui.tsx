/** Tag widgets: coloured badges, the tag field with quick add, the row popover and the list filter. */

import { TAG_NAME_MAX_LENGTH, tagTextColor } from "@budget-budget/core";
import {
  ActionIcon,
  Badge,
  Box,
  Group,
  MultiSelect,
  type MultiSelectProps,
  Popover,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconPlus, IconTag } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { tagsQuery, useSetTransactionTags } from "../accounts/queries.ts";
import { useWorkspaceId } from "../workspaces.tsx";
import { useTagMutations } from "./queries.ts";

export interface TagRef {
  id: string;
  name: string;
  color: string;
}

/** At most this many badges show in a row; the rest hide behind "+N". */
export const VISIBLE_TAGS = 3;

const CREATE_PREFIX = "create:";
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** A coloured badge; the text colour follows the background by contrast. */
export function TagBadge({
  tag,
  onClick,
  title,
}: {
  tag: TagRef;
  /** Makes the badge a button (the register filters by the tag). */
  onClick?: (() => void) | undefined;
  title?: string | undefined;
}) {
  const colors = { backgroundColor: tag.color, color: tagTextColor(tag.color) };
  if (!onClick) {
    return (
      <Badge variant="filled" size="sm" tt="none" style={colors} title={title}>
        {tag.name}
      </Badge>
    );
  }
  return (
    <Badge
      component="button"
      type="button"
      variant="filled"
      size="sm"
      tt="none"
      title={title}
      style={{ ...colors, cursor: "pointer" }}
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        onClick();
      }}
      onDoubleClick={stop}
    >
      {tag.name}
    </Badge>
  );
}

function ColorDot({ color }: { color: string }) {
  return (
    <Box
      component="span"
      aria-hidden
      w={10}
      h={10}
      style={{
        display: "inline-block",
        flexShrink: 0,
        borderRadius: "50%",
        backgroundColor: color,
      }}
    />
  );
}

/**
 * A multi-select of the budget's tags. Typing a name that doesn't exist yet offers to create it
 * on the spot (random colour); the new tag is selected and stays even if the form is cancelled.
 */
export function TagField({
  value,
  onChange,
  inPopover = false,
  ...props
}: {
  /** Selected tag ids. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Inside a popover the dropdown must stay in the popover, or a click on it would close it. */
  inPopover?: boolean;
} & Omit<MultiSelectProps, "data" | "value" | "onChange">) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const tags = useQuery(tagsQuery(workspaceId));
  const { create } = useTagMutations(workspaceId);
  const [search, setSearch] = useState("");
  const list = tags.data?.tags ?? [];
  const colorOf = new Map(list.map((tag) => [tag.id, tag.color]));

  const typed = search.trim();
  const offerCreate =
    typed !== "" &&
    typed.length <= TAG_NAME_MAX_LENGTH &&
    !list.some((tag) => tag.name.toLowerCase() === typed.toLowerCase());
  const data = [
    ...list.map((tag) => ({ value: tag.id, label: tag.name })),
    ...(offerCreate
      ? [{ value: `${CREATE_PREFIX}${typed}`, label: t("tags.createOption", { name: typed }) }]
      : []),
  ];

  const change = async (values: string[]) => {
    const request = values.find((v) => v.startsWith(CREATE_PREFIX));
    if (!request) {
      onChange(values);
      return;
    }
    setSearch("");
    try {
      const tag = await create.mutateAsync({ name: request.slice(CREATE_PREFIX.length) });
      onChange([...values.filter((v) => v !== request), tag.id]);
    } catch {
      notifications.show({ color: "red", message: t("tags.createFailed") });
    }
  };

  return (
    <MultiSelect
      label={t("tags.label")}
      placeholder={value.length === 0 ? t("tags.placeholder") : undefined}
      searchable
      clearable
      // Enter takes the first match, or offers to create the typed name, instead of saving the form.
      selectFirstOptionOnChange
      hidePickedOptions
      nothingFoundMessage={tags.isPending ? undefined : t("tags.none")}
      maxValues={50}
      {...props}
      data={data}
      value={value}
      onChange={change}
      searchValue={search}
      onSearchChange={setSearch}
      // The "create" entry must stay visible whatever was typed.
      filter={({ options, search: query }) =>
        options.filter(
          (option) =>
            "value" in option &&
            (option.value.startsWith(CREATE_PREFIX) ||
              option.label.toLowerCase().includes(query.trim().toLowerCase())),
        )
      }
      renderOption={({ option }) => (
        <Group gap={8} wrap="nowrap">
          {option.value.startsWith(CREATE_PREFIX) ? (
            <IconPlus size={14} aria-hidden />
          ) : (
            <ColorDot color={colorOf.get(option.value) ?? "#868e96"} />
          )}
          <Text size="sm">{option.label}</Text>
        </Group>
      )}
      comboboxProps={{ withinPortal: !inPopover }}
    />
  );
}

/**
 * The tags of a register row: badges (click filters by the tag), "+N" for the rest and, for
 * editors, a "+" that opens a popover with the tag field. Tags are saved right away through
 * their own endpoint, so the transaction itself is not opened, approved or unlocked.
 */
export function RowTags({
  transactionId,
  tags,
  canEdit,
  pending,
  onFilter,
}: {
  transactionId: string;
  tags: TagRef[];
  canEdit: boolean;
  /** An optimistic row that the server doesn't know yet. */
  pending: boolean;
  onFilter: (tagId: string) => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const setTags = useSetTransactionTags(workspaceId);
  const [opened, setOpened] = useState(false);
  const shown = tags.slice(0, VISIBLE_TAGS);
  const hidden = tags.length - shown.length;
  const editable = canEdit && !pending;
  if (tags.length === 0 && !editable) return null;

  const toggle = (event: MouseEvent) => {
    event.stopPropagation();
    setOpened((open) => !open);
  };

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      width={300}
      shadow="md"
      withArrow
      trapFocus
    >
      <Popover.Target>
        <Group
          gap={4}
          wrap="wrap"
          data-testid="row-tags"
          onClick={stop}
          onDoubleClick={stop}
          style={{ display: "inline-flex" }}
        >
          {shown.map((tag) => (
            <TagBadge key={tag.id} tag={tag} onClick={() => onFilter(tag.id)} />
          ))}
          {hidden > 0 && (
            <Tooltip
              label={tags
                .slice(VISIBLE_TAGS)
                .map((tag) => tag.name)
                .join(", ")}
            >
              <Badge
                component="button"
                type="button"
                variant="light"
                color="gray"
                size="sm"
                tt="none"
                style={{ cursor: "pointer" }}
                aria-label={t("tags.moreAria", { count: hidden })}
                onClick={toggle}
              >
                +{hidden}
              </Badge>
            </Tooltip>
          )}
          {editable && (
            <Tooltip label={t("tags.edit")}>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="xs"
                aria-label={t("tags.edit")}
                onClick={toggle}
              >
                <IconPlus size={13} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Popover.Target>
      <Popover.Dropdown
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            setOpened(false);
          }
        }}
      >
        {editable ? (
          <TagField
            inPopover
            data-autofocus
            label={t("tags.label")}
            value={tags.map((tag) => tag.id)}
            onChange={(tagIds) => setTags.mutate({ id: transactionId, tagIds })}
          />
        ) : (
          <Stack gap={6}>
            <Group gap={4}>
              {tags.map((tag) => (
                <TagBadge
                  key={tag.id}
                  tag={tag}
                  onClick={() => {
                    setOpened(false);
                    onFilter(tag.id);
                  }}
                />
              ))}
            </Group>
          </Stack>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

/** The tag filter next to the search field: transactions with at least one of the tags. */
export function TagFilter({
  value,
  onChange,
  ...props
}: {
  value: string[];
  onChange: (ids: string[]) => void;
} & Omit<MultiSelectProps, "data" | "value" | "onChange">) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const tags = useQuery(tagsQuery(workspaceId));
  const list = tags.data?.tags ?? [];
  const colorOf = new Map(list.map((tag) => [tag.id, tag.color]));
  return (
    <MultiSelect
      leftSection={<IconTag size={16} />}
      placeholder={value.length === 0 ? t("tags.filter") : undefined}
      aria-label={t("tags.filter")}
      searchable
      clearable
      nothingFoundMessage={t("tags.none")}
      {...props}
      data={list.map((tag) => ({ value: tag.id, label: tag.name }))}
      value={value}
      onChange={onChange}
      renderOption={({ option }) => (
        <Group gap={8} wrap="nowrap">
          <ColorDot color={colorOf.get(option.value) ?? "#868e96"} />
          <Text size="sm">{option.label}</Text>
        </Group>
      )}
    />
  );
}
