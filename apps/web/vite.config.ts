import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API server, and the origin it accepts writes from (APP_URL). `pnpm demo` runs one instance
// per worktree on its own ports and passes both (docs/development.md#demo-instance).
const api = process.env.BB_API_TARGET ?? "http://localhost:3000";
const appOrigin = process.env.BB_APP_URL ?? api;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // The server only accepts state-changing requests from APP_URL's origin (ADR 0026), so present
    // the dev server as it. The browser's own Sec-Fetch-Site (same-origin) passes through, so a
    // foreign page posting to the dev server is still refused.
    proxy: {
      "/api": { target: api, headers: { origin: appOrigin } },
    },
  },
});
