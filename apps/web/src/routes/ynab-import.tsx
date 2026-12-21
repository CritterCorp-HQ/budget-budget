import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  List,
  Loader,
  Modal,
  PasswordInput,
  Radio,
  SimpleGrid,
  Stack,
  Stepper,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconExternalLink,
  IconFileImport,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import theme from "../theme.module.css";
import styles from "./settings.module.css";
import { StatusIcon } from "./settings-status.tsx";

type BudgetList = InferResponseType<typeof api.ynab.budgets.$post, 200>["budgets"];
type ImportResult = InferResponseType<typeof api.ynab.import.$post, 200>;
type Report = ImportResult["report"];

const YNAB_DEVELOPER_SETTINGS = "https://app.ynab.com/settings/developer";

/** An error answer of the API: `error` is a code for the UI to translate. */
class ImportError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

async function readError(res: Response): Promise<ImportError> {
  try {
    const body = (await res.json()) as { error?: string };
    return new ImportError(body.error ?? "generic");
  } catch {
    return new ImportError("generic");
  }
}

/** The "Aus YNAB importieren" button of the budgets overview with its stepper dialog. */
export function YnabImport() {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button
        variant="subtle"
        leftSection={<IconFileImport size={16} />}
        onClick={() => setOpened(true)}
      >
        {t("ynab.action")}
      </Button>
      {/* Mounted only while open: closing forgets the token and everything read from YNAB. */}
      {opened && <YnabImportDialog onClose={() => setOpened(false)} />}
    </>
  );
}

function YnabImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const format = useFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [token, setToken] = useState("");
  const [budgets, setBudgets] = useState<BudgetList>([]);
  const [ynabBudgetId, setYnabBudgetId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<Report | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const errorText = (error: unknown) => {
    if (!(error instanceof ImportError)) return t("ynab.errors.generic");
    return t(`ynab.errors.${error.code}` as "ynab.errors.generic", {
      defaultValue: t("ynab.errors.generic"),
    });
  };

  const listBudgets = useMutation({
    mutationFn: async () => {
      const res = await api.ynab.budgets.$post({ json: { token: token.trim() } });
      if (!res.ok) throw await readError(res);
      return (await res.json()).budgets;
    },
    onSuccess: (list) => {
      setBudgets(list);
      const first = list[0];
      setYnabBudgetId(first?.id ?? null);
      setName(first?.name ?? "");
      setStep(1);
    },
  });

  const runImport = useMutation({
    mutationFn: async (dryRun: boolean) => {
      if (!ynabBudgetId) throw new ImportError("generic");
      const res = await api.ynab.import.$post({
        json: {
          token: token.trim(),
          ynabBudgetId,
          dryRun,
          ...(name.trim() ? { name: name.trim() } : {}),
        },
      });
      if (!res.ok) throw await readError(res);
      return { dryRun, data: await res.json() };
    },
    onSuccess: async ({ dryRun, data }) => {
      if (dryRun) {
        setPreview(data.report);
        setStep(2);
        return;
      }
      setResult(data);
      setToken(""); // not needed any more
      setStep(3);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });

  const pending = listBudgets.isPending || runImport.isPending;
  const error = listBudgets.error ?? runImport.error;
  const selected = budgets.find((b) => b.id === ynabBudgetId);

  return (
    <Modal
      opened
      onClose={onClose}
      title={t("ynab.title")}
      size="xl"
      closeOnClickOutside={false}
      closeOnEscape={!pending}
      withCloseButton={!pending}
    >
      <Stack gap="lg">
        <Stepper
          classNames={{ steps: styles.steps, separator: styles.separator }}
          active={step}
          allowNextStepsSelect={false}
          size="sm"
        >
          <Stepper.Step label={t("ynab.steps.token")} />
          <Stepper.Step label={t("ynab.steps.budget")} />
          <Stepper.Step label={t("ynab.steps.preview")} />
          <Stepper.Step label={t("ynab.steps.done")} />
        </Stepper>

        {step === 0 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              listBudgets.mutate();
            }}
          >
            <Stack gap="md">
              <Text size="sm">{t("ynab.tokenIntro")}</Text>
              <Alert
                icon={<StatusIcon size={18} status="info" />}
                color="info"
                title={t("ynab.howTo.title")}
              >
                <Stack gap="xs">
                  <Text size="sm">{t("ynab.howTo.steps")}</Text>
                  <Anchor
                    href={YNAB_DEVELOPER_SETTINGS}
                    target="_blank"
                    rel="noreferrer noopener"
                    size="sm"
                  >
                    <Group gap={4} wrap="nowrap">
                      {t("ynab.howTo.link")}
                      <IconExternalLink size={14} />
                    </Group>
                  </Anchor>
                </Stack>
              </Alert>
              <PasswordInput
                label={t("ynab.token")}
                pattern=".*\S.*"
                description={t("ynab.tokenHint")}
                required
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.currentTarget.value)}
              />
              <Group justify="flex-end">
                <Button variant="subtle" onClick={onClose}>
                  {t("ynab.cancel")}
                </Button>
                <Button type="submit" loading={listBudgets.isPending}>
                  {t("ynab.next")}
                </Button>
              </Group>
            </Stack>
          </form>
        )}

        {step === 1 && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (ynabBudgetId && name.trim()) runImport.mutate(true);
            }}
          >
            <Stack gap="md">
              {budgets.length === 0 ? (
                <Text c="dimmed">{t("ynab.noBudgets")}</Text>
              ) : (
                <Radio.Group
                  label={t("ynab.chooseBudget")}
                  value={ynabBudgetId}
                  onChange={(id) => {
                    setYnabBudgetId(id);
                    setName(budgets.find((b) => b.id === id)?.name ?? "");
                  }}
                >
                  <Stack gap="xs" mt="xs">
                    {budgets.map((b) => (
                      <Radio
                        key={b.id}
                        value={b.id}
                        label={`${b.name}${b.currency ? ` (${b.currency})` : ""}`}
                        description={
                          b.lastModifiedOn
                            ? t("ynab.lastModified", { date: format.dateTime(b.lastModifiedOn) })
                            : undefined
                        }
                      />
                    ))}
                  </Stack>
                </Radio.Group>
              )}
              {selected && (
                <TextInput
                  label={t("ynab.newName")}
                  required
                  pattern=".*\S.*"
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              )}
              {pending && (
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="sm" c="dimmed">
                    {t("ynab.reading")}
                  </Text>
                </Group>
              )}
              <Group justify="space-between">
                <Button variant="subtle" disabled={pending} onClick={() => setStep(0)}>
                  {t("ynab.back")}
                </Button>
                <Button loading={runImport.isPending} type="submit" disabled={!ynabBudgetId}>
                  {t("ynab.check")}
                </Button>
              </Group>
            </Stack>
          </form>
        )}

        {step === 2 && preview && (
          <Stack gap="md">
            <Text size="sm">{t("ynab.previewIntro", { name: preview.budgetName })}</Text>
            <ReportView report={preview} />
            {pending && (
              <Group gap="xs">
                <Loader size="xs" />
                <Text size="sm" c="dimmed">
                  {t("ynab.importing")}
                </Text>
              </Group>
            )}
            <Group justify="space-between">
              <Button variant="subtle" disabled={pending} onClick={() => setStep(1)}>
                {t("ynab.back")}
              </Button>
              <Button loading={runImport.isPending} onClick={() => runImport.mutate(false)}>
                {t("ynab.run")}
              </Button>
            </Group>
          </Stack>
        )}

        {step === 3 && result && (
          <Stack gap="md">
            <Alert color="success" icon={<IconCheck size={16} />}>
              {t("ynab.doneIntro", { name: result.report.budgetName })}
            </Alert>
            <ReportView report={result.report} />
            <Group justify="flex-end">
              <Button variant="subtle" onClick={onClose}>
                {t("ynab.close")}
              </Button>
              <Button
                onClick={async () => {
                  if (!result.workspaceId) return;
                  onClose();
                  await navigate({
                    to: "/workspaces/$workspaceId",
                    params: { workspaceId: result.workspaceId },
                  });
                }}
              >
                {t("ynab.open")}
              </Button>
            </Group>
          </Stack>
        )}

        {error && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {errorText(error)}
          </Alert>
        )}
      </Stack>
    </Modal>
  );
}

const LEVEL_COLORS = { skipped: "warning", adjusted: "warning", info: "info" } as const;
const COUNT_KEYS = [
  "accounts",
  "categoryGroups",
  "categories",
  "paymentCategories",
  "debtCategories",
  "assignments",
  "payees",
  "transactions",
  "transfers",
  "splitTransactions",
  "scheduledTransactions",
  "targets",
] as const;

/** Counts, balance check, differences to YNAB and what was left out; used for preview and result. */
function ReportView({ report }: { report: Report }) {
  const { t } = useTranslation();
  const format = useFormat();
  const money = (amount: number) => format.money(amount, report.currency);
  const compared = report.availableCompared;
  const differing = report.availableDifferences;

  return (
    <Stack gap="md">
      <Card withBorder padding="sm">
        <Text fw={600} size="sm" mb="xs">
          {t("ynab.counts.title")}
        </Text>
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
          {COUNT_KEYS.map((key) => (
            <div key={key}>
              <Text size="lg" fw={600}>
                {report.counts[key]}
              </Text>
              <Text size="xs" c="dimmed">
                {t(`ynab.counts.${key}`)}
              </Text>
            </div>
          ))}
        </SimpleGrid>
      </Card>

      <Alert color="success" icon={<IconCheck size={16} />}>
        <Stack gap="xs">
          <Text size="sm">{t("ynab.balances.ok", { count: report.balances.length })}</Text>
          <Accordion variant="unstyled">
            <Accordion.Item value="balances">
              <Accordion.Control p={0}>
                <Text size="sm" c="dimmed">
                  {t("ynab.balances.show")}
                </Text>
              </Accordion.Control>
              <Accordion.Panel>
                <Table.ScrollContainer minWidth={400}>
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>{t("ynab.balances.account")}</Table.Th>
                        <Table.Th className={theme.numeric}>{t("ynab.balances.ours")}</Table.Th>
                        <Table.Th className={theme.numeric}>{t("ynab.balances.ynab")}</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {report.balances.map((b) => (
                        <Table.Tr key={b.account}>
                          <Table.Td>{b.account}</Table.Td>
                          <Table.Td className={theme.numeric} fw={b.ours < 0 ? 700 : undefined}>
                            {money(b.ours)}
                          </Table.Td>
                          <Table.Td className={theme.numeric} fw={b.ynab < 0 ? 700 : undefined}>
                            {money(b.ynab)}
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              </Accordion.Panel>
            </Accordion.Item>
          </Accordion>
        </Stack>
      </Alert>

      <Alert
        icon={<StatusIcon size={18} status="info" />}
        color="info"
        title={t("ynab.differences.title")}
      >
        <Stack gap="xs">
          <Text size="sm">{t("ynab.differences.body")}</Text>
          {report.month && (
            <Text size="sm">
              {differing.length === 0
                ? t("ynab.differences.none", {
                    month: report.month,
                    count: compared,
                  })
                : t("ynab.differences.some", {
                    month: report.month,
                    count: differing.length,
                    total: compared,
                  })}
            </Text>
          )}
          {(differing.length > 0 || report.readyToAssign) && (
            <Table.ScrollContainer minWidth={400}>
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t("ynab.differences.category")}</Table.Th>
                    <Table.Th className={theme.numeric}>{t("ynab.balances.ours")}</Table.Th>
                    <Table.Th className={theme.numeric}>{t("ynab.balances.ynab")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {differing.map((d) => (
                    <Table.Tr key={`${d.group}/${d.category}`}>
                      <Table.Td>
                        {d.category}{" "}
                        <Text span size="xs" c="dimmed">
                          {d.group}
                        </Text>
                      </Table.Td>
                      <Table.Td className={theme.numeric} fw={d.ours < 0 ? 700 : undefined}>
                        {money(d.ours)}
                      </Table.Td>
                      <Table.Td className={theme.numeric} fw={d.ynab < 0 ? 700 : undefined}>
                        {money(d.ynab)}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                  {report.readyToAssign &&
                    report.readyToAssign.ours !== report.readyToAssign.ynab && (
                      <Table.Tr>
                        <Table.Td>{t("ynab.differences.readyToAssign")}</Table.Td>
                        <Table.Td
                          className={theme.numeric}
                          fw={report.readyToAssign.ours < 0 ? 700 : undefined}
                        >
                          {money(report.readyToAssign.ours)}
                        </Table.Td>
                        <Table.Td
                          className={theme.numeric}
                          fw={report.readyToAssign.ynab < 0 ? 700 : undefined}
                        >
                          {money(report.readyToAssign.ynab)}
                        </Table.Td>
                      </Table.Tr>
                    )}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </Stack>
      </Alert>

      <Stack gap="xs">
        <Text fw={600} size="sm">
          {t("ynab.itemsTitle")}
        </Text>
        {report.items.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t("ynab.noItems")}
          </Text>
        ) : (
          <Accordion variant="separated" multiple>
            {report.items.map((item) => (
              <Accordion.Item key={item.code} value={item.code}>
                <Accordion.Control>
                  <Group gap="xs" wrap="nowrap">
                    <Badge
                      size="sm"
                      leftSection={<StatusIcon status={LEVEL_COLORS[item.level]} />}
                      color={LEVEL_COLORS[item.level]}
                      variant="light"
                    >
                      {t(`ynab.levels.${item.level}`)}
                    </Badge>
                    <Text size="sm">
                      {t(`ynab.items.${item.code}.title`)} ({item.count})
                    </Text>
                  </Group>
                </Accordion.Control>
                <Accordion.Panel>
                  <Stack gap="xs">
                    <Text size="sm">{t(`ynab.items.${item.code}.hint`)}</Text>
                    <List size="sm" spacing={2}>
                      {item.examples.map((example) => (
                        <List.Item key={`${example.subject}|${example.detail ?? ""}`}>
                          {example.subject}
                          {example.detail ? ` – ${example.detail}` : ""}
                        </List.Item>
                      ))}
                    </List>
                    {item.count > item.examples.length && (
                      <Text size="xs" c="dimmed">
                        {t("ynab.more", { count: item.count - item.examples.length })}
                      </Text>
                    )}
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        )}
      </Stack>
    </Stack>
  );
}
