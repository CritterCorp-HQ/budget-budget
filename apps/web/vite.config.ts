import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // better-auth only accepts requests from APP_URL's origin, so present the dev server as it.
    proxy: {
      "/api": { target: "http://localhost:3000", headers: { origin: "http://localhost:3000" } },
    },
  },
});
