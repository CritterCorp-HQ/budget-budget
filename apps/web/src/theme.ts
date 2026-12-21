import { cssVariablesResolver, themeFor } from "@crittercorp/brand";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  CloseButton,
  defaultVariantColorsResolver,
  Input,
  mergeThemeOverrides,
  NavLink,
  Select,
  Table,
} from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import { createElement } from "react";
import classes from "./theme.module.css";

const brand = themeFor("budget");
const input = brand.components?.Input;
const badge = brand.components?.Badge;
export const quietBorder = "1px solid var(--quiet-stroke, var(--mantine-color-gray-4))";

const roles = new Set(["success", "warning", "danger", "info"]);

export const theme = mergeThemeOverrides(brand, {
  // The brand fills status colours in every variant; subtle and transparent controls (a trash
  // icon with color="danger") stay quiet ink and only show the gray hover.
  variantColorResolver: (input) =>
    input.color &&
    roles.has(input.color) &&
    (input.variant === "subtle" || input.variant === "transparent")
      ? {
          background: "transparent",
          hover: "var(--mantine-color-gray-1)",
          color: "var(--mantine-color-black)",
          border: "none",
        }
      : (brand.variantColorResolver?.(input) ?? defaultVariantColorsResolver(input)),
  components: {
    // The brand otherwise gives gray notices an info fill and gray metadata the accent.
    Alert: Alert.extend({
      styles: (theme, props, ctx) => {
        const base = brand.components?.Alert?.styles(theme, props, ctx);
        return props.color === "gray"
          ? { ...base, root: { ...base?.root, background: theme.colors.gray[1] } }
          : base;
      },
    }),
    NavLink: NavLink.extend({
      classNames: { root: classes.navigation },
    }),
    Table: Table.extend({ defaultProps: { borderColor: "gray.4" } }),
    Button: Button.extend({
      vars: (_, { variant, color }) =>
        variant === "subtle" && !color ? { root: { "--button-bd": "none" } } : { root: {} },
    }),
    // Repeated actions need hover and focus feedback without a permanent ring.
    ActionIcon: ActionIcon.extend({
      vars: (_, { variant }) =>
        variant === "subtle" || variant === "transparent"
          ? { root: { "--ai-bd": "none" } }
          : { root: {} },
    }),
    // Close actions should look like their neighbouring subtle icons.
    CloseButton: CloseButton.extend({ styles: { root: { border: "none" } } }),
    // Keep brand error and focus feedback while softening in-place editors.
    Input: Input.extend({
      classNames: (_, { variant }) => ({
        ...input?.classNames,
        input:
          variant === "quiet"
            ? [input?.classNames.input, classes.quiet].join(" ")
            : input?.classNames.input,
      }),
      styles: (theme, props, ctx) => {
        const base = input?.styles(theme, props, ctx);
        return props.variant === "quiet"
          ? { ...base, input: { ...base.input, border: quietBorder } }
          : base;
      },
    }),
    // Keep the label fill visible without a heavy frame on every metadata value.
    Badge: Badge.extend({
      styles: (theme, props, ctx) => {
        const base = badge?.styles(theme, props, ctx);
        return {
          ...base,
          root: {
            ...base.root,
            ...(props.color === "gray" && { background: theme.colors.gray[1] }),
            ...(props.variant === "compact" && { border: quietBorder }),
          },
        };
      },
    }),
    // The same chevron as the in-place pickers (account, category), so all dropdowns match.
    Select: Select.extend({
      defaultProps: { rightSection: createElement(IconChevronDown, { size: 14 }) },
    }),
  },
});

export const providerProps = { theme, cssVariablesResolver, forceColorScheme: "light" } as const;
