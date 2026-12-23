/**
 * The budget's expected inflation, on the budget settings page. Owners and editors change it;
 * the investment screen converts its projection with it.
 */
import { Alert, Button, Card, Group, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { budgetSettingsQuery } from "../budget-settings.ts";
import { useFormat } from "../i18n/format.ts";
import { parsePercentInput, rateInputText } from "./accounts/loan/percent.ts";

export function InflationSettings({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { locale } = useFormat();
  const queryClient = useQueryClient();
  const settings = useQuery(budgetSettingsQuery(workspaceId));
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  const save = useMutation({
    mutationFn: async (expectedInflation: number) => {
      const res = await api.workspaces[":workspaceId"]["budget-settings"].inflation.$patch({
        param: { workspaceId },
        json: { expectedInflation },
      });
      if (!res.ok) throw new Error(t("inflation.failed"));
    },
    onSuccess: async () => {
      // The investment screens carry the rate too.
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId] });
      setText(null);
    },
  });

  if (!settings.data) return null;
  const stored = rateInputText(settings.data.expectedInflation, locale);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let rate: number;
    try {
      rate = parsePercentInput(text ?? stored, locale);
    } catch {
      setInvalid(true);
      return;
    }
    save.mutate(rate);
  };

  return (
    <Card withBorder padding="lg">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <Title order={4}>{t("inflation.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("inflation.intro")}
          </Text>
          <Group align="flex-start">
            <TextInput
              label={t("inflation.expected")}
              inputMode="decimal"
              autoComplete="off"
              rightSection={<Text size="sm">%</Text>}
              error={invalid ? t("inflation.invalid") : undefined}
              value={text ?? stored}
              onChange={(e) => {
                setInvalid(false);
                save.reset();
                setText(e.currentTarget.value);
              }}
              style={{ flex: 1 }}
            />
          </Group>
          {save.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {save.error.message}
            </Alert>
          )}
          <Group>
            <Button type="submit" loading={save.isPending}>
              {t("workspace.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Card>
  );
}
