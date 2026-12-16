import type { Exec } from "./exec.ts";

/**
 * Who may have built an image the updater installs (ADR 0025). The images are signed keyless
 * (Sigstore) by CI: the certificate names the workflow that ran, and Fulcio only issues one to
 * that workflow's GitHub OIDC token.
 *
 * The identity is the workflow file in this repository (ci.yml, which release.yml calls) on
 * `main` or a release tag. It is an anchored regular expression (Go/RE2 syntax, as cosign takes
 * it) so no other repository, workflow, branch or pull request ref and no prefix or suffix
 * matches. Owner and repository are matched case-insensitively because GitHub treats them so.
 */
export const SIGNING_POLICY = {
  issuer: "https://token.actions.githubusercontent.com",
  identityRegexp:
    "^https://github\\.com/(?i:crittercorp-hq/budget-budget)/\\.github/workflows/(?:ci|release)\\.yml" +
    "@refs/(?:heads/main|tags/v[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$",
} as const;

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/** Checks that an image was signed by the project's release workflow. Faked in tests. */
export interface ImageVerifier {
  /**
   * `imageRef` must name the image by digest (`repo@sha256:…`), never by tag: a tag can move
   * between the check and the use. Never throws; any failure is `ok: false`.
   */
  verify(imageRef: string): Promise<VerifyResult>;
}

/** `registry/repository@sha256:<64 hex>`; starts with an alphanumeric, so it is never a flag. */
const DIGEST_REF = /^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$/;

/** Verifies with the `cosign` binary that the updater image ships (pinned in the Dockerfile). */
export class CosignVerifier implements ImageVerifier {
  readonly #exec: Exec;
  readonly #binary: string;

  constructor(exec: Exec, { binary = "cosign" } = {}) {
    this.#exec = exec;
    this.#binary = binary;
  }

  async verify(imageRef: string): Promise<VerifyResult> {
    if (!DIGEST_REF.test(imageRef)) {
      return { ok: false, reason: `"${imageRef}" is not an image digest reference` };
    }
    let result: Awaited<ReturnType<Exec>>;
    try {
      // No --insecure-ignore-* flags: the signing certificate's transparency log proof (SCT) and
      // the Rekor entry are required.
      result = await this.#exec(this.#binary, [
        "verify",
        "--certificate-oidc-issuer",
        SIGNING_POLICY.issuer,
        "--certificate-identity-regexp",
        SIGNING_POLICY.identityRegexp,
        "--output",
        "json",
        imageRef,
      ]);
    } catch (error) {
      return { ok: false, reason: `Could not run cosign: ${describe(error)}` };
    }
    if (result.code !== 0) {
      return { ok: false, reason: summarize(result.stderr) || `cosign exited with ${result.code}` };
    }
    // The exit code decides. In addition, whatever cosign reports must be about the digest we
    // asked for (it can't be anything else for a digest reference; this is a tripwire).
    const digest = imageRef.slice(imageRef.indexOf("@") + 1);
    for (const reported of reportedDigests(result.stdout)) {
      if (reported !== digest) {
        return { ok: false, reason: `cosign verified ${reported} instead of ${digest}` };
      }
    }
    return { ok: true };
  }
}

/** The image digests in cosign's JSON output (an array of signature payloads). */
function reportedDigests(stdout: string): string[] {
  try {
    const payloads: unknown = JSON.parse(stdout);
    if (!Array.isArray(payloads)) return [];
    return payloads.flatMap((payload) => {
      const digest = payload?.critical?.image?.["docker-manifest-digest"];
      return typeof digest === "string" ? [digest] : [];
    });
  } catch {
    return [];
  }
}

function summarize(stderr: string): string {
  const text = stderr.replace(/\s+/g, " ").trim();
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
