import type { Translation } from "./de.ts";

/** Typed against the German source: a missing or extra key is a compile error. */
export const en: Translation = {
  common: {
    appName: "Budget Budget",
    tagline: "Mushroom, mushroom.",
    language: "Language",
  },
  nav: {
    system: "System",
  },
  home: {
    connecting: "Connecting to the server …",
    unreachable: "Server unreachable",
    serverStatus: "Server {{status}} · {{version}}",
  },
  system: {
    title: "System",
    runningVersion: "Running version",
    restarting: "Restarting …",
    updating: "Updating",
    unreachable: "Server unreachable",
    updates: {
      title: "Updates",
      unconfiguredTitle: "Updating from the UI is not set up",
      unconfiguredBody:
        "This needs the <code>updater</code> service from the bundled <code>compose.yaml</code> (see docs/operations/deployment.md).",
      updaterUnreachable: "Updater unreachable",
      lastChecked: "Last checked: {{date}}",
      availableTitle: "New version available",
      backupNotice:
        "The database is backed up before the update. The app is briefly unavailable while it restarts.",
      upToDate: "Up to date (<code>{{version}}</code>)",
      errorTitle: "Error",
      check: "Check for updates",
      install: "Update now",
      lastUpdate: "Last update {{date}}: <code>{{from}}</code> → <code>{{to}}</code>",
      lastUpdateOk: "succeeded",
      lastUpdateFailed: "failed",
      backup: "Backup <code>{{file}}</code>",
      log: "Log",
    },
    state: {
      checking: "Checking …",
      updating: "Updating …",
      failed: "Error",
      available: "Update available",
      current: "Up to date",
    },
  },
};
