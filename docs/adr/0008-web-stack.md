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
  (inputs, number/date pickers, modals, notifications, AppShell), and theming. Budget Budget uses light mode only
  ([ADR 0101](0101-crittercorp-styleguide.md)). Custom styles via CSS modules with `postcss-preset-mantine`. No utility-class CSS
  framework (Tailwind was tried and removed: it puts styling into markup and leaves us building
  every component ourselves).
- i18n with [i18next](https://www.i18next.com) + `react-i18next`: German is the source language
  (`apps/web/src/i18n/de.ts`), English is typed against it (`en.ts`), so a missing or unknown key
  is a compile error, also in `t("…")` calls. Chosen for plurals, interpolation and `<Trans>`
  (markup inside translated sentences) without custom code; the translations are plain TS objects,
  so replacing the library later only touches `i18n/` and the `t` call sites. Language comes from
  `localStorage`, else `navigator.languages`, else German. Dates, numbers and money are formatted
  through `useFormat()`.
- Drag and drop with [dnd-kit](https://dndkit.com) (`@dnd-kit/core` + `sortable`): maintained,
  works with React 19 and plain DOM/Mantine elements (table rows included), and ships pointer,
  touch and keyboard sensors plus screen-reader announcements, which we localize. Dragging starts
  at a dedicated handle only, so touch scrolling never drags. Failures surface as Mantine
  notifications (`@mantine/notifications`).
- Typed API calls via Hono's RPC client using the server's exported `Api` type — no generated
  client, no OpenAPI step.

## Consequences

- No Node rendering server; the API process serves everything.
- We follow Mantine's look and conventions instead of fighting them; the theme lives in
  `apps/web/src/theme.ts`.
- Largest ecosystem for complex UI components (data grids, virtualization, drag and drop).
