/** Type-only entry point for the web client (Hono RPC). */
import type { createApi } from "./app.ts";

export type Api = ReturnType<typeof createApi>;
