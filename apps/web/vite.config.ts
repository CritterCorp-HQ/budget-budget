import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// The API server, and the origin it accepts writes from (APP_URL). `pnpm demo` runs one instance
// per worktree on its own ports and passes both (docs/development.md#demo-instance).
const api = process.env.BB_API_TARGET ?? "http://localhost:3000";
const appOrigin = process.env.BB_APP_URL ?? api;

export default defineConfig({
  plugins: [
    react(),
    // Installable app and offline entry (docs/adr/0030-offline-entry-and-pwa.md). The service
    // worker (Workbox, generated at build time) precaches the app shell only; `/api` is never
    // cached by it. There is none in development: `pnpm dev` behaves as before.
    VitePWA({
      // A new version is offered ("Neue Version verfügbar"), not swapped in silently.
      registerType: "prompt",
      // Registered by `offline/update-prompt.tsx`, which shows the notification.
      injectRegister: false,
      manifest: {
        id: "/",
        name: "Budget Budget",
        short_name: "Budget",
        description: "Umschlag-Budgetierung für den Haushalt: selbst gehostet, mit Bankimport.",
        lang: "de",
        start_url: "/",
        scope: "/",
        display: "standalone",
        // Mantine's green (the primary color, theme.ts) and a plain background for the splash.
        theme_color: "#40c057",
        background_color: "#ffffff",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,png,webmanifest}"],
        // Only needed when the app is installed, and the browser fetches them for that itself.
        globIgnores: ["icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"],
        // Client-side routing: every navigation gets the shell, except the API and the MCP
        // endpoint (`/mcp`, ADR 0028), which live outside `/api`.
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/mcp(\/|$)/],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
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
