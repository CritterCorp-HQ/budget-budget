import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // The server only accepts state-changing requests from APP_URL's origin (ADR 0026), so present
    // the dev server as it. The browser's own Sec-Fetch-Site (same-origin) passes through, so a
    // foreign page posting to the dev server is still refused.
    proxy: {
      "/api": { target: "http://localhost:3000", headers: { origin: "http://localhost:3000" } },
    },
  },
});
