/** The "Tags" tab: create, rename, recolour and delete the budget's tags (docs/domain/data-model.md#tags). */
import {
  normalizeTagColor,
  randomTagColor,
  TAG_COLORS,
  TAG_NAME_MAX_LENGTH,
} from "@budget-budget/core";
import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  ColorInput,
  ColorPicker,
  ColorSwatch,
  Group,
  Modal,
  Popover,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { IconAlertTriangle, IconPlus, IconTrash } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, type Tag, tagsQuery } from "../accounts/queries.ts";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { useTagMutations } from "./queries.ts";
import { TagBadge } from "./tag-ui.tsx";
import styles from "./tags.module.css";

export function TagsPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const canEdit = budget?.role !== "viewer";
  const tags = useQuery(tagsQuery(workspaceId));
  const mutations = useTagMutations(workspaceId);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const rows = tags.data?.tags ?? [];

  return (
    <Stack gap="lg" maw={800}>
      <Group justify="space-between" align="flex-start">
        <Stack gap={4}>
          <Title order={2}>{t("tags.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("tags.intro")}
          </Text>
        </Stack>
        {canEdit && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
            {t("tags.new")}
          </Button>
        )}
      </Group>

      {tags.isPending ? (
        <Skeleton height={64} />
      ) : tags.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("tags.loadFailed")}
        </Alert>
      ) : rows.length === 0 ? (
        <Text c="dimmed">{t("tags.empty")}</Text>
      ) : (
        <Stack gap="xs">
          {rows.map((tag) => (
            <TagRow
              // A change from elsewhere (another member renamed it) resets the inline fields.
              key={`${tag.id}:${tag.name}:${tag.color}`}
              workspaceId={workspaceId}
              tag={tag}
              canEdit={canEdit}
              onDelete={() => setDeleting(tag)}
            />
          ))}
        </Stack>
      )}

      {creating && <NewTagDialog workspaceId={workspaceId} onClose={() => setCreating(false)} />}
      <Modal
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t("tags.deleteTitle")}
      >
        {deleting && (
          <Stack>
            <Text size="sm">{t("tags.deleteBody", { name: deleting.name })}</Text>
            <Text size="sm" fw={500}>
              {t("tags.deleteImpact", { count: deleting.count })}
            </Text>
            <Group justify="flex-end">
              <Button variant="subtle" onClick={() => setDeleting(null)}>
                {t("tags.cancel")}
              </Button>
              <Button
                color="danger"
                loading={mutations.remove.isPending}
                onClick={async () => {
                  try {
                    await mutations.remove.mutateAsync(deleting.id);
                  } catch {
                    // Already gone elsewhere: the list reloads either way.
                  }
                  setDeleting(null);
                }}
              >
                {t("tags.delete")}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

/** New tag colour: the 12 theme colours as swatches, free hex. */
function TagColorInput(props: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  error?: string | null;
}) {
  return (
    <ColorInput
      format="hex"
      withEyeDropper={false}
      swatches={[...TAG_COLORS]}
      swatchesPerRow={6}
      closeOnColorSwatchClick
      {...props}
    />
  );
}

/** One tag with inline editing of name and colour (saved when leaving the field). */
function TagRow({
  workspaceId,
  tag,
  canEdit,
  onDelete,
}: {
  workspaceId: string;
  tag: Tag;
  canEdit: boolean;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { update } = useTagMutations(workspaceId);
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState(tag.color);
  const [error, setError] = useState<string | null>(null);
  const save = (changes: { name?: string; color?: string }, revert: () => void) => {
    setError(null);
    update.mutate(
      { id: tag.id, ...changes },
      {
        onError: (e) => {
          revert();
          setError(
            e instanceof ApiError && e.code === "name_taken"
              ? t("tags.nameTaken")
              : t("tags.saveFailed"),
          );
        },
      },
    );
  };
  const saveName = () => {
    const next = name.trim();
    if (next === tag.name) return setName(tag.name);
    if (next === "") {
      setName(tag.name);
      return;
    }
    save({ name: next }, () => setName(tag.name));
  };
  const saveColor = (value: string) => {
    const next = normalizeTagColor(value);
    if (!next) return setColor(tag.color);
    if (next === tag.color) return;
    save({ color: next }, () => {
      setColor(tag.color);
    });
  };

  const count = (
    <Anchor
      renderRoot={(props) => (
        <Link
          to="/workspaces/$workspaceId/accounts"
          params={{ workspaceId }}
          search={{ tags: tag.id }}
          {...props}
        />
      )}
      size="sm"
      style={{ whiteSpace: "nowrap" }}
    >
      {t("tags.count", { count: tag.count })}
    </Anchor>
  );

  if (!canEdit) {
    return (
      <Group justify="space-between" wrap="nowrap">
        <TagBadge tag={tag} />
        {count}
      </Group>
    );
  }
  return (
    <Stack gap={2}>
      <Group className={styles.row} gap="xs" align="flex-start">
        <Popover position="bottom-start" trapFocus returnFocus>
          <Popover.Target>
            <ActionIcon variant="subtle" size={36} aria-label={`${t("tags.color")}: ${tag.name}`}>
              <ColorSwatch color={color} size={20} />
            </ActionIcon>
          </Popover.Target>
          <Popover.Dropdown>
            <ColorPicker
              format="hex"
              value={color}
              onChange={setColor}
              onChangeEnd={saveColor}
              swatches={[...TAG_COLORS]}
              swatchesPerRow={6}
            />
          </Popover.Dropdown>
        </Popover>
        <TextInput
          variant="quiet"
          aria-label={t("tags.name")}
          maxLength={TAG_NAME_MAX_LENGTH}
          value={name}
          error={error}
          onChange={(e) => setName(e.currentTarget.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "Escape") {
              setName(tag.name);
              e.currentTarget.blur();
            }
          }}
        />
        <Group gap="xs" wrap="nowrap" h={36}>
          {count}
          <Tooltip label={t("tags.delete")}>
            <ActionIcon
              variant="subtle"
              aria-label={`${t("tags.delete")}: ${tag.name}`}
              onClick={onDelete}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
    </Stack>
  );
}

/** "Neuer Tag": name and colour, the colour pre-filled at random. Mounted per use. */
function NewTagDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { create } = useTagMutations(workspaceId);
  const [name, setName] = useState("");
  const [color, setColor] = useState(() => randomTagColor());
  const [error, setError] = useState<string | null>(null);
  const [colorError, setColorError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const hex = normalizeTagColor(color);
    setError(name.trim() ? null : t("tags.nameRequired"));
    setColorError(hex ? null : t("tags.colorInvalid"));
    if (!name.trim() || !hex) return;
    try {
      await create.mutateAsync({ name: name.trim(), color: hex });
      onClose();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "name_taken"
          ? t("tags.nameTaken")
          : t("tags.saveFailed"),
      );
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("tags.new")}>
      <form onSubmit={submit}>
        <Stack>
          <TextInput
            label={t("tags.name")}
            data-autofocus
            maxLength={TAG_NAME_MAX_LENGTH}
            value={name}
            error={error}
            onChange={(e) => {
              setName(e.currentTarget.value);
              setError(null);
            }}
          />
          <TagColorInput
            label={t("tags.color")}
            error={colorError}
            value={color}
            onChange={(value) => {
              setColor(value);
              setColorError(null);
            }}
          />
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              {t("tags.cancel")}
            </Button>
            <Button type="submit" loading={create.isPending}>
              {t("tags.add")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
