import { Stack } from "@mantine/core";
import { useWorkspaceId } from "../workspaces.tsx";
import { ConnectionsSection } from "./connections.tsx";
import { CredentialsSection } from "./credentials.tsx";
import { useBankCredentials } from "./queries.ts";

/**
 * Bank import: the budget's Enable Banking application (setup wizard) and the bank connections
 * that use it (docs/integrations/enable-banking.md#setup-flow-ui). Until the application is set up
 * it comes first; afterwards the connections are what matters and move to the top.
 */
export function BankImportPage() {
  const credentials = useBankCredentials(useWorkspaceId());
  const connectionsFirst = Boolean(credentials.data?.credentials);
  return (
    <Stack gap="xl">
      {connectionsFirst ? (
        <>
          <ConnectionsSection />
          <CredentialsSection />
        </>
      ) : (
        <>
          <CredentialsSection />
          <ConnectionsSection />
        </>
      )}
    </Stack>
  );
}
