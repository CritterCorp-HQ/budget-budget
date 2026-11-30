import { spawn } from "node:child_process";
import type { Writable } from "node:stream";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Exec = (
  command: string,
  args: string[],
  options?: { stdout?: Writable },
) => Promise<ExecResult>;

/** Runs a command without a shell. With `stdout`, output is streamed there instead of captured. */
export const exec: Exec = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    if (options.stdout) {
      child.stdout.pipe(options.stdout);
    } else {
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
    }
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
