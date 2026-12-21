import { MAX_DISPLAY_NAME_LENGTH, MIN_PASSWORD_LENGTH } from "@budget-budget/core";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Code,
  CopyButton,
  Group,
  Loader,
  Paper,
  PasswordInput,
  PinInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy, IconDownload } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import {
  changeDisplayName,
  changePassword,
  confirmTwoFactor,
  disableTwoFactor,
  enableTwoFactor,
  meQuery,
  regenerateBackupCodes,
} from "../session.ts";
import { SessionsCard } from "./account-sessions.tsx";
import { ApiTokensCard } from "./account-tokens.tsx";
import { SettingsPage } from "./settings-page.tsx";
import { StatusIcon } from "./settings-status.tsx";

/** Backup codes below this count get a hint to generate new ones. */
const LOW_BACKUP_CODES = 3;

const securityQuery = {
  queryKey: ["account-security"],
  queryFn: async () => {
    const res = await api.account.security.$get();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
} as const;

type View =
  | { kind: "idle" }
  | { kind: "password"; purpose: "enable" | "regenerate" | "disable" }
  | { kind: "scan"; uri: string; backupCodes: string[] }
  | { kind: "codes"; codes: string[] };

/** Account and security settings of the signed-in user. */
export function AccountPage() {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const security = useQuery(securityQuery);
  const [view, setView] = useState<View>({ kind: "idle" });

  const idle = () => {
    setView({ kind: "idle" });
    void security.refetch();
  };

  const enabled = security.data?.twoFactorEnabled ?? false;
  const remaining = security.data?.backupCodesRemaining ?? 0;

  return (
    <SettingsPage>
      <Title order={2}>{t("account.title")}</Title>
      {me.data && (
        <Text c="dimmed">
          {t("account.signedInAs", { name: me.data.user.name, email: me.data.user.email })}
        </Text>
      )}

      {me.data && <DisplayName current={me.data.user.name} />}

      <ChangePassword />

      <SessionsCard />

      <ApiTokensCard />

      <Paper withBorder p="lg" radius="md">
        <Stack gap="md">
          <Group justify="space-between" wrap="nowrap">
            <Title order={3}>{t("account.twoFactor.title")}</Title>
            {security.data && (
              <Badge
                size="sm"
                leftSection={<StatusIcon status={enabled ? "success" : "gray"} />}
                color={enabled ? "success" : "gray"}
              >
                {enabled ? t("account.twoFactor.active") : t("account.twoFactor.inactive")}
              </Badge>
            )}
          </Group>

          {security.isPending ? (
            <Loader size="sm" />
          ) : security.isError ? (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {t("account.twoFactor.failed")}
            </Alert>
          ) : view.kind === "idle" ? (
            <>
              <Text size="sm">{t("account.twoFactor.intro")}</Text>
              {enabled ? (
                <Stack gap="sm">
                  <Text size="sm">{t("account.twoFactor.remaining", { count: remaining })}</Text>
                  {remaining <= LOW_BACKUP_CODES && (
                    <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
                      {t("account.twoFactor.low")}
                    </Alert>
                  )}
                  <Group>
                    <Button
                      variant="subtle"
                      onClick={() => setView({ kind: "password", purpose: "regenerate" })}
                    >
                      {t("account.twoFactor.regenerate")}
                    </Button>
                    <Button
                      variant="subtle"
                      onClick={() => setView({ kind: "password", purpose: "disable" })}
                    >
                      {t("account.twoFactor.disable")}
                    </Button>
                  </Group>
                </Stack>
              ) : (
                <Group>
                  <Button onClick={() => setView({ kind: "password", purpose: "enable" })}>
                    {t("account.twoFactor.enable")}
                  </Button>
                </Group>
              )}
            </>
          ) : view.kind === "password" ? (
            <PasswordPrompt
              key={view.purpose}
              submitLabel={
                view.purpose === "enable"
                  ? t("account.twoFactor.next")
                  : view.purpose === "regenerate"
                    ? t("account.twoFactor.regenerate")
                    : t("account.twoFactor.disableTitle")
              }
              destructive={view.purpose === "disable"}
              hint={
                view.purpose === "regenerate"
                  ? t("account.twoFactor.regenerateHint")
                  : view.purpose === "disable"
                    ? t("account.twoFactor.disableHint")
                    : undefined
              }
              onCancel={idle}
              onSubmit={async (password) => {
                if (view.purpose === "enable") {
                  const { totpURI, backupCodes } = await enableTwoFactor(password);
                  setView({ kind: "scan", uri: totpURI, backupCodes });
                } else if (view.purpose === "regenerate") {
                  setView({ kind: "codes", codes: await regenerateBackupCodes(password) });
                } else {
                  await disableTwoFactor(password);
                  idle();
                }
              }}
            />
          ) : view.kind === "scan" ? (
            <ScanStep
              uri={view.uri}
              onCancel={idle}
              onConfirmed={() => setView({ kind: "codes", codes: view.backupCodes })}
            />
          ) : (
            <BackupCodes codes={view.codes} onDone={idle} />
          )}
        </Stack>
      </Paper>
    </SettingsPage>
  );
}

/** Current + new password; signs out the other devices. */
function DisplayName({ current }: { current: string }) {
  const { t } = useTranslation();
  const [name, setName] = useState(current);
  const save = useMutation({ mutationFn: () => changeDisplayName(name) });
  const empty = name.trim() === "";
  return (
    <Paper withBorder p="lg" radius="md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!empty && name.trim() !== current) save.mutate();
        }}
      >
        <Stack gap="sm">
          <Title order={3}>{t("account.profile.title")}</Title>
          <TextInput
            description={t("account.profile.intro")}
            aria-label={t("account.profile.title")}
            autoComplete="name"
            pattern=".*\S.*"
            error={save.error?.message}
            required
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            value={name}
            onChange={(e) => {
              save.reset();
              setName(e.currentTarget.value);
            }}
          />

          {save.isSuccess && (
            <Alert color="success" icon={<IconCheck size={16} />}>
              {t("account.profile.done")}
            </Alert>
          )}
          <Group>
            <Button type="submit" loading={save.isPending}>
              {t("account.profile.submit")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  );
}

export function ChangePassword() {
  const { t } = useTranslation();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const mismatch = repeat !== next;
  const change = useMutation({
    mutationFn: () => changePassword(current, next),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setRepeat("");
      setSubmitted(false);
    },
  });
  return (
    <Paper withBorder p="lg" radius="md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(true);
          if (!mismatch) change.mutate();
        }}
      >
        <Stack gap="sm">
          <Title order={3}>{t("account.password.title")}</Title>
          <Text size="sm">{t("account.password.intro")}</Text>
          <PasswordInput
            label={t("account.password.current")}
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.currentTarget.value)}
          />
          <PasswordInput
            label={t("account.password.new")}
            description={t("auth.passwordHint")}
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            required
            value={next}
            onChange={(e) => setNext(e.currentTarget.value)}
          />
          <PasswordInput
            label={t("account.password.confirm")}
            autoComplete="new-password"
            required
            error={submitted && mismatch ? t("account.password.mismatch") : undefined}
            value={repeat}
            onChange={(e) => setRepeat(e.currentTarget.value)}
          />
          {change.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {change.error.message}
            </Alert>
          )}
          {change.isSuccess && (
            <Alert color="success" icon={<IconCheck size={16} />}>
              {t("account.password.done")}
            </Alert>
          )}
          <Group>
            <Button type="submit" loading={change.isPending}>
              {t("account.password.submit")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  );
}

/** Asks for the password again before a security-relevant change. */
export function PasswordPrompt({
  submitLabel,
  destructive = false,
  hint,
  onSubmit,
  onCancel,
}: {
  submitLabel: string;
  destructive?: boolean;
  hint?: string | undefined;
  onSubmit: (password: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const submit = useMutation({ mutationFn: onSubmit });
  const handle = (event: FormEvent) => {
    event.preventDefault();
    submit.mutate(password);
  };
  return (
    <form onSubmit={handle}>
      <Stack gap="sm">
        {hint && <Text size="sm">{hint}</Text>}
        <PasswordInput
          label={t("account.twoFactor.password")}
          description={t("account.twoFactor.passwordHelp")}
          autoComplete="current-password"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
        />
        {submit.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {submit.error.message}
          </Alert>
        )}
        <Group>
          <Button
            type="submit"
            {...(destructive && { color: "danger" })}
            loading={submit.isPending}
          >
            {submitLabel}
          </Button>
          <Button variant="subtle" onClick={onCancel}>
            {t("account.twoFactor.cancel")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** The secret of an otpauth URI, grouped in fours for typing it in by hand. */
const readableSecret = (uri: string) => {
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  return secret.replace(/(.{4})/g, "$1 ").trim();
};

/** QR code + manual key, then a code from the app that activates the second factor. */
export function ScanStep({
  uri,
  onConfirmed,
  onCancel,
}: {
  uri: string;
  onConfirmed: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const confirm = useMutation({
    mutationFn: async (value: string) => {
      await confirmTwoFactor(value);
      onConfirmed();
    },
    onError: () => setCode(""),
  });
  const submit = (value: string) => {
    if (value.length === 6 && !confirm.isPending) confirm.mutate(value);
  };
  const secret = readableSecret(uri);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit(code);
      }}
    >
      <Stack gap="md">
        <Stack gap="xs">
          <Text fw={600}>{t("account.twoFactor.scanTitle")}</Text>
          <Text size="sm" c="dimmed">
            {t("account.twoFactor.scanHelp")}
          </Text>
          {/* Always dark on white, whatever the color scheme: scanners need the contrast. */}
          <Paper bg="#ffffff" p="sm" w="fit-content" withBorder>
            <QRCodeSVG
              value={uri}
              size={176}
              marginSize={0}
              bgColor="#ffffff"
              fgColor="#000000"
              title={t("account.twoFactor.qrAlt")}
            />
          </Paper>
          <Group gap="xs">
            <Text size="sm">{t("account.twoFactor.secret")}:</Text>
            <Code>{secret}</Code>
            <CopyButton value={secret.replaceAll(" ", "")}>
              {({ copied, copy }) => (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                  onClick={copy}
                >
                  {copied ? t("account.twoFactor.copied") : t("account.twoFactor.copy")}
                </Button>
              )}
            </CopyButton>
          </Group>
        </Stack>

        <Stack gap="xs">
          <Text fw={600}>{t("account.twoFactor.codeTitle")}</Text>
          <Text size="sm" c="dimmed">
            {t("account.twoFactor.codeHelp")}
          </Text>
          <PinInput
            getInputProps={() => ({ required: true })}
            length={6}
            type="number"
            oneTimeCode
            inputMode="numeric"
            aria-label={t("account.twoFactor.codeLabel")}
            value={code}
            onChange={setCode}
            onComplete={submit}
            error={confirm.isError}
          />
        </Stack>
        {confirm.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {confirm.error.message}
          </Alert>
        )}
        <Group>
          <Button type="submit" loading={confirm.isPending}>
            {t("account.twoFactor.activate")}
          </Button>
          <Button variant="subtle" onClick={onCancel}>
            {t("account.twoFactor.cancel")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** Backup codes, shown once: copy or download them, then confirm they are saved. */
export function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const text = `${codes.join("\n")}\n`;

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = t("account.twoFactor.downloadName");
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Stack gap="sm">
      <Text fw={600}>{t("account.twoFactor.backupTitle")}</Text>
      <Text size="sm">{t("account.twoFactor.backupHelp")}</Text>
      <Paper withBorder p="sm">
        <SimpleGrid cols={2} spacing="xs">
          {codes.map((code) => (
            <Code key={code} fz="sm">
              {code}
            </Code>
          ))}
        </SimpleGrid>
      </Paper>
      <Group gap="xs">
        <CopyButton value={text}>
          {({ copied, copy }) => (
            <Button
              size="xs"
              variant="subtle"
              leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              onClick={copy}
            >
              {copied ? t("account.twoFactor.copied") : t("account.twoFactor.copy")}
            </Button>
          )}
        </CopyButton>
        <Button
          size="xs"
          variant="subtle"
          leftSection={<IconDownload size={14} />}
          onClick={download}
        >
          {t("account.twoFactor.download")}
        </Button>
      </Group>
      <Checkbox
        label={t("account.twoFactor.saved")}
        checked={saved}
        onChange={(e) => setSaved(e.currentTarget.checked)}
      />
      <Group>
        <Button disabled={!saved} onClick={onDone}>
          {t("account.twoFactor.done")}
        </Button>
      </Group>
    </Stack>
  );
}
