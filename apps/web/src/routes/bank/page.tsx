import { Stack } from "@mantine/core";
import { ConnectionsSection } from "./connections.tsx";
import { CredentialsSection } from "./credentials.tsx";

/**
 * Bank import: first the budget's Enable Banking application (setup wizard), then the bank
 * connections that use it (docs/integrations/enable-banking.md#setup-flow-ui).
 */
export function BankImportPage() {
  return (
    <Stack gap="xl">
      <CredentialsSection />
      <ConnectionsSection />
    </Stack>
  );
}
