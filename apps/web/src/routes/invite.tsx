import { Alert, Anchor, Button, Loader, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useGuardedSignOut } from "../offline/sign-out.tsx";
import { authErrorMessage, meQuery, refreshSession, signOut } from "../session.ts";
import { CredentialsForm, SignInForm } from "./auth.tsx";

/** What an invitation link leads to: sign up (the only way once the instance is closed) or join. */
export function InvitePage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { token } = useParams({ strict: false }) as { token: string };
  const [mode, setMode] = useState<"new" | "existing">("new");

  const invitation = useQuery({
    queryKey: ["invitation", token],
    queryFn: async () => {
      const res = await api.invitations[":token"].$get({ param: { token } });
      return res.ok ? res.json() : null;
    },
    retry: false,
  });
  const me = useQuery(meQuery);
  const guardedSignOut = useGuardedSignOut(() => signOut());

  const joined = async (workspaceId: string | null) => {
    await refreshSession();
    if (workspaceId)
      await router.navigate({ to: "/workspaces/$workspaceId", params: { workspaceId } });
    else await router.navigate({ to: "/" });
  };

  const accept = async () => {
    const res = await api.invitations[":token"].accept.$post({ param: { token } });
    if (res.status === 403) throw new Error(t("invite.mismatch"));
    if (!res.ok) throw new Error(t("auth.errors.generic"));
    return joined((await res.json()).workspaceId);
  };
  const join = useMutation({ mutationFn: accept });

  if (invitation.isPending || me.isPending) return <Loader />;
  const info = invitation.data;
  if (!info) {
    return (
      <Alert
        color="warning"
        icon={<IconAlertTriangle size={16} />}
        title={t("invite.invalidTitle")}
      >
        {t("invite.invalidBody")}
      </Alert>
    );
  }

  const user = me.data;
  return (
    <Stack gap="md">
      <Title ta="center" order={2}>
        {t("invite.summary", {
          inviter: info.inviterName,
          workspace: info.workspaceName,
          role: t(`roles.${info.role}`),
        })}
      </Title>
      {info.email && <Text c="dimmed">{t("invite.onlyForEmail", { email: info.email })}</Text>}

      {user ? (
        <Stack gap="sm">
          <Text>{t("invite.loggedInAs", { name: user.user.name })}</Text>
          {join.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {join.error.message}
            </Alert>
          )}
          <Button loading={join.isPending} onClick={() => join.mutate()}>
            {t("invite.join")}
          </Button>
          <Anchor component="button" type="button" size="sm" onClick={guardedSignOut.request}>
            {t("invite.otherAccount")}
          </Anchor>
          {guardedSignOut.dialog}
        </Stack>
      ) : mode === "new" ? (
        <Stack gap="sm">
          <CredentialsForm
            withName
            submitLabel={t("invite.createAccount")}
            initialEmail={info.email ?? undefined}
            onSubmit={async (values) => {
              const res = await api.invitations[":token"]["sign-up"].$post({
                param: { token },
                json: values,
              });
              if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string };
                throw new Error(authErrorMessage(body.error, res.status));
              }
              await joined((await res.json()).workspaceId);
            }}
          />
          <Anchor component="button" type="button" size="sm" onClick={() => setMode("existing")}>
            {t("invite.haveAccount")}
          </Anchor>
        </Stack>
      ) : (
        <Stack gap="sm">
          <SignInForm
            submitLabel={t("invite.loginAndJoin")}
            initialEmail={info.email ?? undefined}
            onSignedIn={accept}
          />
          <Anchor component="button" type="button" size="sm" onClick={() => setMode("new")}>
            {t("invite.needAccount")}
          </Anchor>
        </Stack>
      )}
    </Stack>
  );
}
