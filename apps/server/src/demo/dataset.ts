/**
 * The demo data set (docs/development.md#demo-instance). Pure and deterministic: the same `today`
 * gives the same data, and every date is relative to it, so a fresh seed always looks current.
 * `seed.ts` loads it through the API.
 *
 * An app adds its domain data per workspace here (and loads it in `seed.ts`) instead of clicking
 * data together for screenshots or reviews.
 */

export interface DemoWorkspace {
  name: string;
}

export interface DemoPerson {
  name: string;
  email: string;
  password: string;
}

export interface DemoDataset {
  /** Owner of the instance and of both workspaces. */
  owner: DemoPerson;
  /** Joins the main workspace as an editor (not in single-person mode). */
  partner: DemoPerson;
  /** An open invitation to the main workspace (not in single-person mode). */
  invitation: { email: string; role: "viewer" };
  /** In single-person mode: the owner's only workspace. */
  main: DemoWorkspace;
  /** Not in single-person mode. */
  second: DemoWorkspace;
}

export const DEMO_LOGIN = { email: "demo@example.com", password: "demo-demo-demo" } as const;

// --- Dates ("YYYY-MM-DD", UTC calendar arithmetic) ------------------------------------------

const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return format(d);
}

/** The whole data set for `today`. */
export function demoDataset({ today }: { today: string }): DemoDataset {
  // `today` anchors every date once the app's domain data lands here.
  void today;
  return {
    owner: { name: "Alex", ...DEMO_LOGIN },
    partner: { name: "Sam", email: "sam@example.com", password: DEMO_LOGIN.password },
    invitation: { email: "oma.ilse@example.com", role: "viewer" },
    main: { name: "Zuhause" },
    second: { name: "Verein" },
  };
}
