# 0101 — Budget Budget follows the CritterCorp styleguide

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The [suite styleguide](https://styleguide.crittercorp.app) supplies a shared palette,
fonts and Mantine components. A budget needs many amounts and actions visible together.
Clarity and density take priority over decorative emphasis.

## Decision

Pin `@crittercorp/brand` exactly (initially 1.0.1). Load fonts.css and styles.css after
Mantine. Use `providerProps` from theme.ts in the app and tests. It merges local overrides
into `themeFor("budget")` with the suite CSS resolver. Force light in HTML and Mantine.
Use ink (#000) on paper (#FEF6EA) and reserve Budget green (#19F678) for selection,
interaction and the [cast icons](../../apps/web/public/icons.md).

- Use `color="danger"` for failures and destructive confirmations, `warning` for attention,
  `success` for completion and `info` for information. Pair status fills with ink icons and
  words. Use `notify` from notify.tsx (defaults to info) and `StatusIcon` from
  status-icon.tsx. For inline errors use ink text beside a danger icon. Avoid coloured text such as `c="red"` on paper due to contrast.
- An action that only opens a confirmation stays quiet (subtle button or subtle ActionIcon
  with an accessible name). The danger fill belongs to the confirming button in the dialog
  and to destructive actions that act at once. No filled danger buttons repeated per row.
- Keep the primary action of a form enabled. Validate on submit and show the error at the
  field; a disabled main button looks switched off and gives no reason.
- Keep currency signs and minus signs. Set negative balances in bold ink; flows such as
  activity, inflows and outflows stay regular weight. Debt alone
  is ordinary. For overspending use a danger fill with ink amount and an explicit
  overspent label or accessible icon. Underfunding gets warning with a shortfall label
  or accessible icon. Positive balances can stay plain. Never rely on hue alone.
- Use gray for neutral Badge and Alert fills, uncoloured subtle buttons for secondary
  actions and subtle ActionIcons with accessible names for repeated controls. Use compact
  badges in rows. Keep form inputs framed. Use `variant="quiet"` for inline editing and
  dense filters, or `quietBorder` plus the quiet CSS class for custom pickers. Preserve focus.
- Keep Table gray.4 row rules. Apply `numeric` from theme.module.css to numeric headers
  and cells for right alignment and tabular figures. On phones keep labels with values,
  stack controls and contain any necessary horizontal scroll within the table.
- Preserve user-selected account, category and tag hues via explicit swatch styles.
  The variant resolver maps non-role colours to ink or accent. Keep chart series distinct
  with their existing hues and provide labels or legends. Keep QR codes black on white.

## Consequences

The app shares suite typography and interaction states. There is no dark palette.
Check changes and package upgrades in the German demo at desktop and 390 px, including
hover, focus and selected rows. Keep shared overrides small and screen layout local.
