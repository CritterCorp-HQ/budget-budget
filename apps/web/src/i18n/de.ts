/**
 * German is the source language: its shape defines the keys every other language must provide
 * (see `en.ts`). Keys are grouped by screen; `common` holds what several screens share.
 */
export const de = {
  common: {
    appName: "Budget Budget",
    tagline: "Mushroom, mushroom.",
    language: "Sprache",
  },
  nav: {
    system: "System",
  },
  home: {
    connecting: "Verbinde mit dem Server …",
    unreachable: "Server nicht erreichbar",
    serverStatus: "Server {{status}} · {{version}}",
  },
  system: {
    title: "System",
    runningVersion: "Laufende Version",
    restarting: "Neustart …",
    updating: "Update läuft",
    unreachable: "Server nicht erreichbar",
    updates: {
      title: "Updates",
      unconfiguredTitle: "Updates aus der Oberfläche sind nicht eingerichtet",
      unconfiguredBody:
        "Dafür braucht es den <code>updater</code>-Dienst aus der mitgelieferten <code>compose.yaml</code> (siehe docs/operations/deployment.md).",
      updaterUnreachable: "Updater nicht erreichbar",
      lastChecked: "Zuletzt geprüft: {{date}}",
      availableTitle: "Neue Version verfügbar",
      backupNotice:
        "Vor dem Update wird die Datenbank gesichert. Die App ist während des Neustarts kurz nicht erreichbar.",
      upToDate: "Aktuell (<code>{{version}}</code>)",
      errorTitle: "Fehler",
      check: "Nach Updates suchen",
      install: "Jetzt aktualisieren",
      lastUpdate: "Letztes Update {{date}}: <code>{{from}}</code> → <code>{{to}}</code>",
      lastUpdateOk: "erfolgreich",
      lastUpdateFailed: "fehlgeschlagen",
      backup: "Backup <code>{{file}}</code>",
      log: "Protokoll",
    },
    state: {
      checking: "Prüft …",
      updating: "Aktualisiert …",
      failed: "Fehler",
      available: "Update verfügbar",
      current: "Aktuell",
    },
  },
};

export type Translation = typeof de;
