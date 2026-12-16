import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "./exec.ts";
import { CosignVerifier, SIGNING_POLICY } from "./verify.ts";

const DIGEST = `sha256:${"a".repeat(64)}`;
const REF = `ghcr.io/crittercorp-hq/budget-budget@${DIGEST}`;

/** Records the cosign invocations and answers with a canned result. */
function fakeExec(result: ExecResult | Error) {
  const calls: { command: string; args: string[] }[] = [];
  const exec: Exec = async (command, args) => {
    calls.push({ command, args });
    if (result instanceof Error) throw result;
    return result;
  };
  return { exec, calls };
}

const signed = (digest = DIGEST): ExecResult => ({
  code: 0,
  stdout: JSON.stringify([{ critical: { image: { "docker-manifest-digest": digest } } }]),
  stderr: "",
});

describe("CosignVerifier", () => {
  it("asks cosign for the pinned issuer and identity, by digest", async () => {
    const { exec, calls } = fakeExec(signed());
    expect(await new CosignVerifier(exec).verify(REF)).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        command: "cosign",
        args: [
          "verify",
          "--certificate-oidc-issuer",
          "https://token.actions.githubusercontent.com",
          "--certificate-identity-regexp",
          SIGNING_POLICY.identityRegexp,
          "--output",
          "json",
          REF,
        ],
      },
    ]);
    // The transparency log and certificate timestamp checks are never switched off.
    expect(calls[0]?.args.some((arg) => arg.startsWith("--insecure"))).toBe(false);
  });

  it("refuses when cosign finds no valid signature", async () => {
    const { exec } = fakeExec({
      code: 1,
      stdout: "",
      stderr: "Error: no signatures found\nerror during command execution: no signatures found\n",
    });
    const result = await new CosignVerifier(exec).verify(REF);
    expect(result).toEqual({
      ok: false,
      reason: "Error: no signatures found error during command execution: no signatures found",
    });
  });

  it("refuses when the certificate identity doesn't match", async () => {
    const { exec } = fakeExec({
      code: 1,
      stdout: "",
      stderr: 'Error: expected SAN value to match regex "…", got "https://github.com/evil/x"',
    });
    const result = await new CosignVerifier(exec).verify(REF);
    expect(result.ok).toBe(false);
  });

  it("refuses when cosign can't run or fails without a message", async () => {
    const missing = await new CosignVerifier(
      fakeExec(new Error("spawn cosign ENOENT")).exec,
    ).verify(REF);
    expect(missing).toEqual({ ok: false, reason: "Could not run cosign: spawn cosign ENOENT" });

    const silent = await new CosignVerifier(
      fakeExec({ code: 3, stdout: "", stderr: "" }).exec,
    ).verify(REF);
    expect(silent).toEqual({ ok: false, reason: "cosign exited with 3" });
  });

  it("shortens a very long error", async () => {
    const { exec } = fakeExec({ code: 1, stdout: "", stderr: "x".repeat(5000) });
    const result = await new CosignVerifier(exec).verify(REF);
    expect(!result.ok && result.reason.length).toBeLessThan(700);
  });

  it("refuses a verification that reports another digest", async () => {
    const { exec } = fakeExec(signed(`sha256:${"b".repeat(64)}`));
    const result = await new CosignVerifier(exec).verify(REF);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining("instead of") });
  });

  it("accepts output cosign formats differently, the exit code decides", async () => {
    for (const stdout of ["", "not json", "{}", "[]", "[null]"]) {
      const { exec } = fakeExec({ code: 0, stdout, stderr: "" });
      expect(await new CosignVerifier(exec).verify(REF)).toEqual({ ok: true });
    }
  });

  it("never runs cosign for anything but a digest reference", async () => {
    for (const ref of [
      "ghcr.io/crittercorp-hq/budget-budget:edge",
      "ghcr.io/crittercorp-hq/budget-budget",
      "ghcr.io/crittercorp-hq/budget-budget@sha256:abc",
      `--help@${DIGEST}`,
      `-x ghcr.io/a@${DIGEST}`,
      `GHCR.io/a@${DIGEST}`,
      "",
    ]) {
      const { exec, calls } = fakeExec(signed());
      const result = await new CosignVerifier(exec).verify(ref);
      expect(result.ok, ref).toBe(false);
      expect(calls, ref).toEqual([]);
    }
  });
});

describe("signing policy", () => {
  // cosign takes Go (RE2) regular expressions; the pattern only uses syntax JavaScript knows too.
  const identity = new RegExp(SIGNING_POLICY.identityRegexp);
  const workflow = (
    ref: string,
    path = ".github/workflows/ci.yml",
    repo = "CritterCorp-HQ/budget-budget",
  ) => `https://github.com/${repo}/${path}@${ref}`;

  it("accepts the CI and release workflow of this repository on main and release tags", () => {
    for (const ref of [
      "refs/heads/main",
      "refs/tags/v1.2.3",
      "refs/tags/v0.1.0",
      "refs/tags/v1.3.0-beta.1",
    ]) {
      expect(identity.test(workflow(ref)), ref).toBe(true);
      expect(identity.test(workflow(ref, ".github/workflows/release.yml")), ref).toBe(true);
    }
    // GitHub names owner and repository case-insensitively.
    expect(
      identity.test(workflow("refs/heads/main", undefined, "crittercorp-hq/budget-budget")),
    ).toBe(true);
  });

  it("rejects every other ref", () => {
    for (const ref of [
      "refs/heads/feature",
      "refs/heads/main-evil",
      "refs/heads/main/x",
      "refs/heads/Main",
      "refs/heads/",
      "refs/pull/1/merge",
      "refs/tags/v1",
      "refs/tags/v1.2",
      "refs/tags/v1.2.3/x",
      "refs/tags/v1.2.3-",
      "refs/tags/1.2.3",
      "refs/tags/latest",
      "main",
      "",
    ]) {
      expect(identity.test(workflow(ref)), ref).toBe(false);
    }
  });

  it("rejects other repositories, workflows and prefixes or suffixes around the identity", () => {
    const good = workflow("refs/heads/main");
    for (const bad of [
      workflow("refs/heads/main", undefined, "CritterCorp-HQ/budget-budget-evil"),
      workflow("refs/heads/main", undefined, "evil/budget-budget"),
      // The repository's owner before it moved to the organization.
      workflow("refs/heads/main", undefined, "Frdnspnzr/budget-budget"),
      workflow("refs/heads/main", undefined, "CritterCorp-HQ/budget-budget/../evil"),
      workflow("refs/heads/main", ".github/workflows/evil.yml"),
      workflow("refs/heads/main", ".github/workflows/ci.yml.evil"),
      workflow("refs/heads/main", ".github/workflows/sub/ci.yml"),
      workflow("refs/heads/main", "other/ci.yml"),
      `${good}x`,
      `${good}\n`,
      `x${good}`,
      ` ${good}`,
      good.replace("https://", "http://"),
      good.replace("github.com", "github.com.evil.com"),
      "keyless@projectsigstore.iam.gserviceaccount.com",
      "",
    ]) {
      expect(identity.test(bad), bad).toBe(false);
    }
  });

  it("trusts GitHub Actions' OIDC issuer only, exactly", () => {
    expect(SIGNING_POLICY.issuer).toBe("https://token.actions.githubusercontent.com");
  });
});
