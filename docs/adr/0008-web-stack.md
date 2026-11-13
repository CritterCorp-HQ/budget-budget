# 0008 — Web: React SPA with Vite, TanStack, Mantine

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

The main screens (budget grid, transaction list) are highly interactive: inline editing, keyboard
navigation, instant recalculation. The app is behind a login, so server-side rendering and SEO
don't matter. The UI quality is the whole point of the project (see vision).

## Decision

- React SPA built with Vite, served as static files by the server.
- TanStack Router (type-safe routes, search params as state) and TanStack Query (server state,
  optimistic updates).
- [Mantine](https://mantine.dev) as the component library: complete, accessible components
  (inputs, number/date pickers, modals, notifications, AppShell), theming and dark mode out of the
  box. Custom styles via CSS modules with `postcss-preset-mantine`. No utility-class CSS
  framework (Tailwind was tried and removed: it puts styling into markup and leaves us building
  every component ourselves).
- Typed API calls via Hono's RPC client using the server's exported `Api` type — no generated
  client, no OpenAPI step.

## Consequences

- No Node rendering server; the API process serves everything.
- We follow Mantine's look and conventions instead of fighting them; the theme lives in
  `apps/web/src/theme.ts`.
- Largest ecosystem for complex UI components (data grids, virtualization, drag and drop).
