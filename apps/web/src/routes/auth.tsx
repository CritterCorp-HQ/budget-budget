import { Alert, Button, PasswordInput, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { safeRedirect, signIn, signUp } from "../session.ts";

/** Email + password (+ name) form shared by setup, login and the invitation page. */
export function CredentialsForm({
  withName,
  submitLabel,
  initialEmail,
  onSubmit,
}: {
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
        {withName && (
          <TextInput
            label={t("auth.name")}
            autoComplete="name"
            required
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
          minLength={withName ? 8 : undefined}
          required
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
        />
        {submit.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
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
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Stack gap="md">
      <Title order={2}>{t("auth.setupTitle")}</Title>
      <Text c="dimmed">{t("auth.setupIntro")}</Text>
      <CredentialsForm
        withName
        submitLabel={t("auth.setupSubmit")}
        onSubmit={async (values) => {
          await signUp(values);
          await router.navigate({ to: "/" });
        }}
      />
    </Stack>
  );
}

export function LoginPage({ redirect }: { redirect: string | undefined }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Stack gap="md">
      <Title order={2}>{t("auth.loginTitle")}</Title>
      <CredentialsForm
        withName={false}
        submitLabel={t("auth.loginSubmit")}
        onSubmit={async ({ email, password }) => {
          await signIn({ email, password });
          const target = safeRedirect(redirect);
          if (target) router.history.push(target);
          else await router.navigate({ to: "/" });
        }}
      />
    </Stack>
  );
}
