import { z } from "zod";
import { isProxyEntry } from "./lib/client-ip.ts";

const schema = z.object({
  APP_URL: z.url().default("http://localhost:3000"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url(),
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
  SETUP_TOKEN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().trim().min(32).optional(),
  ),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  /** Shown in the admin UI; set by the image build (branch@commit or release tag). */
  APP_VERSION: z.string().default("dev"),
  /** Internal URL of the updater sidecar; enables updates from the admin page. */
  UPDATER_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  /**
   * Reverse proxies (IPs/CIDRs, comma-separated) whose `X-Forwarded-For` is believed. Without
   * them the socket address is the client IP (lib/client-ip.ts).
   */
  TRUSTED_PROXIES: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
    )
    .refine(
      (entries) => entries.every(isProxyEntry),
      "TRUSTED_PROXIES: IP addresses or CIDR ranges, comma-separated",
    ),
  /**
   * Reject breached passwords on sign-up and password change by asking Have I Been Pwned's range
   * API (only a 5-character hash prefix is sent). Set to `false` for installations that must not
   * make this outgoing call.
   */
  PASSWORD_BREACH_CHECK: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /**
   * Fetch consumer price indexes from the IMF for the inflation comparison of investment
   * accounts. Only the requested regions are sent. `false`: stored values stay in use.
   */
  INFLATION_DATA_FETCH: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Disable scheduled jobs and handle explicit requests in-process in the demo. */
  BACKGROUND_JOBS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Directory with the built web app. Served by the API process in production. */
  WEB_DIST: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
