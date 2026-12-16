// Checks that an image was signed by this project's release workflow, with the same policy the
// updater applies (src/verify.ts) and the cosign on the PATH. Exits non-zero if not.
//   node apps/updater/scripts/verify-image.ts ghcr.io/crittercorp-hq/budget-budget@sha256:<digest>
// Used by CI right after signing (a policy that doesn't match what CI signs is caught there), and
// by update.sh on the host (through the running updater container, which ships cosign).
import { exec } from "../src/exec.ts";
import { CosignVerifier, SIGNING_POLICY } from "../src/verify.ts";

const imageRef = process.argv[2];
if (!imageRef) {
  console.error("Usage: verify-image.ts <registry/repository@sha256:digest>");
  process.exit(2);
}

const result = await new CosignVerifier(exec).verify(imageRef);
if (!result.ok) {
  console.error(`✗ ${imageRef} is not signed by this project's release workflow: ${result.reason}`);
  process.exit(1);
}
console.log(
  `✓ ${imageRef} is signed by ${SIGNING_POLICY.identityRegexp} (${SIGNING_POLICY.issuer})`,
);
