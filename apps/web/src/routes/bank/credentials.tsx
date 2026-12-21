import {
  Alert,
  Anchor,
  Button,
  Card,
  CopyButton,
  FileInput,
  Group,
  List,
  Loader,
  Modal,
  Stack,
  Stepper,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../../api.ts";
import { useFormat } from "../../i18n/format.ts";
import styles from "../settings.module.css";
import { StatusIcon } from "../settings-status.tsx";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { bankCredentialsQuery, useBankCredentials } from "./queries.ts";

const ENABLE_BANKING = "https://enablebanking.com";
const CONTROL_PANEL = "https://enablebanking.com/cp/applications";
const LINKED_ACCOUNTS_DOCS = "https://enablebanking.com/docs/api/linked-accounts/";

type Warning = "redirect_url_missing" | "not_production" | "inactive";

class SaveError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Enable Banking application: setup wizard for owners, status for everyone else. */
export function CredentialsSection() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const credentials = useBankCredentials(workspaceId);

  if (credentials.isPending) return <Loader size="sm" />;
  if (credentials.isError)
    return (
      <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
        {t("bankCredentials.loadFailed")}
      </Alert>
    );

  const { credentials: current, redirectUrl } = credentials.data;

  return (
    <Stack gap="md">
      <Title order={3}>{t("bankCredentials.title")}</Title>
      {budget?.role === "owner" ? (
        <OwnerView workspaceId={workspaceId} current={current} redirectUrl={redirectUrl} />
      ) : (
        <Text c="dimmed">
          {current ? t("bankCredentials.readOnlyDone") : t("bankCredentials.readOnlyMissing")}
        </Text>
      )}
    </Stack>
  );
}

function OwnerView({
  workspaceId,
  current,
  redirectUrl,
}: {
  workspaceId: string;
  current: { applicationId: string; createdAt: string } | null;
  redirectUrl: string;
}) {
  // The wizard stays open after saving so the owner can read step 3; `replacing` also keeps it
  // from being swapped for the card when the refetched status arrives.
  const [wizard, setWizard] = useState(false);
  if (current && !wizard) {
    return (
      <ConfiguredCard
        workspaceId={workspaceId}
        current={current}
        onReplace={() => setWizard(true)}
      />
    );
  }
  return (
    <Wizard
      workspaceId={workspaceId}
      redirectUrl={redirectUrl}
      startStep={current ? 1 : 0}
      onCancel={current ? () => setWizard(false) : undefined}
      onSaving={() => setWizard(true)}
      onDone={() => setWizard(false)}
    />
  );
}

function ConfiguredCard({
  workspaceId,
  current,
  onReplace,
}: {
  workspaceId: string;
  current: { applicationId: string; createdAt: string };
  onReplace: () => void;
}) {
  const { t } = useTranslation();
  const { date } = useFormat();
  const queryClient = useQueryClient();
  const [opened, { open, close }] = useDisclosure(false);

  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.credentials.$delete({
        param: { workspaceId },
      });
      if (res.status === 409) throw new SaveError("has_connections");
      if (!res.ok) throw new SaveError("failed");
    },
    onSuccess: async () => {
      close();
      await queryClient.invalidateQueries({ queryKey: bankCredentialsQuery(workspaceId).queryKey });
    },
  });

  return (
    <Card withBorder>
      <Group justify="space-between" align="flex-start">
        <div>
          <Text size="sm" c="dimmed">
            {t("bankCredentials.applicationId")}
          </Text>
          <Text ff="monospace">{current.applicationId}</Text>
          <Text size="sm" c="dimmed" mt="xs">
            {t("bankCredentials.since", { date: date(current.createdAt) })}
          </Text>
        </div>
        <Group>
          <Button variant="subtle" onClick={onReplace}>
            {t("bankCredentials.replace")}
          </Button>
          <Button
            variant="light"
            color="danger"
            onClick={() => {
              remove.reset();
              open();
            }}
          >
            {t("bankCredentials.remove")}
          </Button>
        </Group>
      </Group>
      <Modal opened={opened} onClose={close} title={t("bankCredentials.removeTitle")}>
        <Stack>
          <Text>{t("bankCredentials.removeBody")}</Text>
          {remove.error instanceof SaveError && (
            <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
              {remove.error.code === "has_connections"
                ? t("bankCredentials.hasConnections")
                : t("bankCredentials.failed")}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={close}>
              {t("bankCredentials.cancel")}
            </Button>
            <Button color="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t("bankCredentials.remove")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

function Wizard({
  workspaceId,
  redirectUrl,
  startStep,
  onCancel,
  onSaving,
  onDone,
}: {
  workspaceId: string;
  redirectUrl: string;
  startStep: number;
  onCancel: (() => void) | undefined;
  onSaving: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [active, setActive] = useState(startStep);
  const [applicationId, setApplicationId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pem, setPem] = useState("");
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.credentials.$put({
        param: { workspaceId },
        json: { applicationId: applicationId.trim(), privateKeyPem: pem.trim() },
      });
      if (res.ok) return (await res.json()).warnings as Warning[];
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new SaveError(body.error ?? "failed");
    },
    onSuccess: async (result) => {
      onSaving();
      setWarnings(result);
      setSaved(true);
      setPem("");
      setFile(null);
      setActive(2);
      await queryClient.invalidateQueries({ queryKey: bankCredentialsQuery(workspaceId).queryKey });
    },
  });

  const pickFile = async (next: File | null) => {
    setFile(next);
    if (next) setPem(await next.text());
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  const errorText = (error: unknown) => {
    if (!(error instanceof SaveError)) return t("bankCredentials.failed");
    switch (error.code) {
      case "invalid_key":
        return t("bankCredentials.errors.invalidKey");
      case "credentials_rejected":
        return t("bankCredentials.errors.rejected");
      case "provider_unreachable":
        return t("bankCredentials.errors.unreachable");
      default:
        return t("bankCredentials.failed");
    }
  };

  const link = (href: string) => <Anchor href={href} target="_blank" rel="noreferrer" />;

  return (
    <Stack>
      <Text c="dimmed">{t("bankCredentials.intro")}</Text>
      <Stepper
        classNames={{ steps: styles.steps, separator: styles.separator }}
        active={active}
        onStepClick={setActive}
        allowNextStepsSelect={false}
      >
        <Stepper.Step label={t("bankCredentials.step1.label")}>
          <Stack gap="sm" mt="md">
            <Text>{t("bankCredentials.step1.intro")}</Text>
            <List type="ordered" spacing="xs">
              <List.Item>
                <Trans
                  i18nKey="bankCredentials.step1.signUp"
                  components={{ a: link(ENABLE_BANKING) }}
                />
              </List.Item>
              <List.Item>
                <Trans
                  i18nKey="bankCredentials.step1.register"
                  components={{ a: link(CONTROL_PANEL) }}
                />
              </List.Item>
              <List.Item>
                <Trans i18nKey="bankCredentials.step1.environment" components={{ b: <b /> }} />
              </List.Item>
              <List.Item>
                {t("bankCredentials.step1.redirect")}
                <Group gap="xs" mt={4}>
                  <Text ff="monospace" size="sm">
                    {redirectUrl}
                  </Text>
                  <CopyButton value={redirectUrl}>
                    {({ copied, copy }) => (
                      <Button size="compact-xs" variant="light" onClick={copy}>
                        {copied ? t("bankCredentials.copied") : t("bankCredentials.copy")}
                      </Button>
                    )}
                  </CopyButton>
                </Group>
              </List.Item>
              <List.Item>{t("bankCredentials.step1.key")}</List.Item>
            </List>
            <Group>
              {onCancel && (
                <Button variant="subtle" onClick={onCancel}>
                  {t("bankCredentials.cancel")}
                </Button>
              )}
              <Button onClick={() => setActive(1)}>{t("bankCredentials.next")}</Button>
            </Group>
          </Stack>
        </Stepper.Step>

        <Stepper.Step label={t("bankCredentials.step2.label")}>
          <form onSubmit={submit}>
            <Stack gap="sm" mt="md">
              <Text>{t("bankCredentials.step2.intro")}</Text>
              <TextInput
                label={t("bankCredentials.applicationId")}
                description={t("bankCredentials.step2.applicationIdHint")}
                value={applicationId}
                onChange={(e) => setApplicationId(e.currentTarget.value)}
                required
              />
              <FileInput
                label={t("bankCredentials.step2.file")}
                placeholder={t("bankCredentials.step2.filePlaceholder")}
                accept=".pem,.key,text/plain"
                value={file}
                onChange={pickFile}
                clearable
              />
              <Textarea
                label={t("bankCredentials.step2.paste")}
                description={t("bankCredentials.step2.pasteHint")}
                value={pem}
                onChange={(e) => setPem(e.currentTarget.value)}
                autosize
                minRows={3}
                maxRows={8}
                styles={{ input: { fontFamily: "monospace" } }}
                required
              />
              {save.error && (
                <Alert icon={<StatusIcon size={18} status="danger" />} color="danger">
                  {errorText(save.error)}
                </Alert>
              )}
              <Group>
                <Button variant="subtle" onClick={() => setActive(0)}>
                  {t("bankCredentials.back")}
                </Button>
                {onCancel && (
                  <Button variant="subtle" onClick={onCancel}>
                    {t("bankCredentials.cancel")}
                  </Button>
                )}
                <Button type="submit" loading={save.isPending}>
                  {t("bankCredentials.step2.submit")}
                </Button>
              </Group>
            </Stack>
          </form>
        </Stepper.Step>

        <Stepper.Step label={t("bankCredentials.step3.label")}>
          <Stack gap="sm" mt="md">
            {saved && (
              <Alert icon={<StatusIcon size={18} status="success" />} color="success">
                {t("bankCredentials.step3.saved")}
              </Alert>
            )}
            {warnings.map((w) => (
              <Alert key={w} icon={<StatusIcon size={18} status="warning" />} color="warning">
                {t(`bankCredentials.warnings.${w}`, { redirectUrl })}
              </Alert>
            ))}
            <Text>{t("bankCredentials.step3.intro")}</Text>
            <List type="ordered" spacing="xs">
              <List.Item>
                <Trans
                  i18nKey="bankCredentials.step3.open"
                  components={{ a: link(CONTROL_PANEL) }}
                />
              </List.Item>
              <List.Item>{t("bankCredentials.step3.activate")}</List.Item>
              <List.Item>{t("bankCredentials.step3.link")}</List.Item>
            </List>
            <Alert icon={<StatusIcon size={18} status="info" />} color="info">
              <Trans
                i18nKey="bankCredentials.step3.onlyLinked"
                components={{ a: link(LINKED_ACCOUNTS_DOCS) }}
              />
            </Alert>
            <Group>
              <Button onClick={onDone}>{t("bankCredentials.step3.done")}</Button>
            </Group>
          </Stack>
        </Stepper.Step>
      </Stepper>
    </Stack>
  );
}
