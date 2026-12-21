import "@mantine/core/styles.css";
import "@mantine/charts/styles.css";
import "@mantine/notifications/styles.css";
import "@crittercorp/brand/fonts.css";
import "@crittercorp/brand/styles.css";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n/index.ts";
import { queryClient } from "./query-client.ts";
import { router } from "./router.tsx";
import { providerProps } from "./theme.ts";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");

// Installable and usable offline (ADR 0030); the service worker only exists in production builds.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void import("./offline/update-prompt.tsx").then((m) => m.registerServiceWorker());
}

createRoot(root).render(
  <StrictMode>
    <MantineProvider {...providerProps}>
      <Notifications position="bottom-center" />
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
