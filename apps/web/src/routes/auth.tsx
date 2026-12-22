import { MAX_USER_NAME_LENGTH, MIN_PASSWORD_LENGTH } from "@budget-budget/core";
import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  PasswordInput,
  PinInput,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { safeRedirect, signIn, signUp, verifyTwoFactor } from "../session.ts";

/** Email + password (+ name) form shared by setup, login and the invitation page. */
export function CredentialsForm({
  children,
  withName,
  submitLabel,
  initialEmail,
  onSubmit,
}: {
  children?: React.ReactNode;
  withName: boolean;
  submitLabel: string;
  initialEmail?: string | undefined;
  onSubmit: (values: { name: string; email: string; password: string }) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail ?? "");
  const [password, setPassword] = useState("");
  const submit = useMutation({ mutationFn: onSubmit });

  const handle = (event: FormEvent) => {
    event.preventDefault();
    submit.mutate({ name: name.trim(), email: email.trim(), password });
  };

  return (
    <form onSubmit={handle}>
      <Stack gap="sm">
        {children}
        {withName && (
          <TextInput
            label={t("auth.name")}
            autoComplete="name"
            required
            maxLength={MAX_USER_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        )}
        <TextInput
          label={t("auth.email")}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.currentTarget.value)}
        />
        <PasswordInput
          label={t("auth.password")}
          description={withName ? t("auth.passwordHint") : undefined}
          autoComplete={withName ? "new-password" : "current-password"}
          minLength={withName ? MIN_PASSWORD_LENGTH : undefined}
          required
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
        />
        {submit.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {submit.error.message}
          </Alert>
        )}
        <Button type="submit" loading={submit.isPending}>
          {submitLabel}
        </Button>
      </Stack>
    </form>
  );
}

export function SetupPage() {
  const [setupToken, setSetupToken] = useState("");
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Stack gap="md">
      <Title ta="center" order={2}>
        {t("auth.setupTitle")}
      </Title>
      <Text c="dimmed">{t("auth.setupIntro")}</Text>
      <CredentialsForm
        withName
        submitLabel={t("auth.setupSubmit")}
        onSubmit={async (values) => {
          await signUp({ ...values, setupToken: setupToken.trim() });
          await router.navigate({ to: "/" });
        }}
      >
        <PasswordInput
          label={t("auth.setupToken")}
          description={t("auth.setupTokenHint")}
          required
          autoComplete="off"
          value={setupToken}
          onChange={(e) => setSetupToken(e.currentTarget.value)}
        />
      </CredentialsForm>
    </Stack>
  );
}

/**
 * Second login step for users with two-factor authentication: the 6-digit code of the
 * authenticator app, or a backup code. The password step already happened; the server holds a
 * short-lived challenge for this browser (ADR 0021).
 */
export function TwoFactorStep({
  onVerified,
  onCancel,
}: {
  onVerified: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const verify = useMutation({
    mutationFn: async (value: string) => {
      await verifyTwoFactor({ kind: backup ? "backup" : "totp", code: value, trustDevice });
      await onVerified();
    },
    onError: () => setCode(""),
  });

  const submit = (value: string) => {
    if (value.trim() && !verify.isPending) verify.mutate(value);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit(code);
      }}
    >
      <Stack gap="sm">
        <Title ta="center" order={3}>
          {t("auth.twoFactorTitle")}
        </Title>
        <Text c="dimmed" size="sm">
          {backup ? t("auth.backupIntro") : t("auth.twoFactorIntro")}
        </Text>
        {backup ? (
          <TextInput
            key="backup"
            label={t("auth.backupCode")}
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
          />
        ) : (
          <Group justify="center">
            <PinInput
              key="totp"
              length={6}
              type="number"
              oneTimeCode
              inputMode="numeric"
              autoFocus
              aria-label={t("auth.twoFactorTitle")}
              value={code}
              onChange={setCode}
              onComplete={submit}
              error={verify.isError}
            />
          </Group>
        )}
        <Checkbox
          label={t("auth.trustDevice")}
          checked={trustDevice}
          onChange={(e) => setTrustDevice(e.currentTarget.checked)}
        />
        {verify.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {verify.error.message}
          </Alert>
        )}
        <Button type="submit" loading={verify.isPending}>
          {t("auth.verify")}
        </Button>
        <Group justify="space-between">
          <Anchor
            component="button"
            type="button"
            size="sm"
            onClick={() => {
              setBackup(!backup);
              setCode("");
              verify.reset();
            }}
          >
            {backup ? t("auth.useAuthenticator") : t("auth.useBackupCode")}
          </Anchor>
          <Anchor component="button" type="button" size="sm" onClick={onCancel}>
            {t("auth.backToLogin")}
          </Anchor>
        </Group>
      </Stack>
    </form>
  );
}

/**
 * Email + password and, for users with two-factor authentication, the second step.
 * `onSignedIn` runs once a session exists (after either step).
 */
export function SignInForm({
  submitLabel,
  initialEmail,
  onSignedIn,
}: {
  submitLabel: string;
  initialEmail?: string | undefined;
  onSignedIn: () => Promise<unknown>;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [secondStep, setSecondStep] = useState(false);
  if (secondStep) {
    return <TwoFactorStep onVerified={onSignedIn} onCancel={() => setSecondStep(false)} />;
  }
  return (
    <CredentialsForm
      withName={false}
      submitLabel={submitLabel}
      initialEmail={email}
      onSubmit={async (values) => {
        setEmail(values.email);
        const { twoFactorRequired } = await signIn(values);
        if (twoFactorRequired) setSecondStep(true);
        else await onSignedIn();
      }}
    />
  );
}

export function LoginPage({ redirect }: { redirect: string | undefined }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Stack gap="md">
      <Title ta="center" order={2}>
        {t("auth.loginTitle")}
      </Title>
      <SignInForm
        submitLabel={t("auth.loginSubmit")}
        onSignedIn={async () => {
          const target = safeRedirect(redirect);
          if (target) router.history.push(target);
          else await router.navigate({ to: "/" });
        }}
      />
    </Stack>
  );
}
