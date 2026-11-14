/** The repetition choices of the entry form and the schedule dialog. */

export type Unit = "once" | "day" | "week" | "month" | "year";
export interface Frequency {
  unit: Unit;
  interval: number;
}

/** "never" = a one-off entry; "custom" = every n days/weeks/months/years. */
export const PRESETS = [
  "never",
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
  "custom",
] as const;
export type Preset = (typeof PRESETS)[number];

/** A repetition: what an entry form can ask for ("once" is a future date without repetition). */
export interface Repeat {
  unit: Exclude<Unit, "once">;
  interval: number;
}

export const CUSTOM_UNITS = ["day", "week", "month", "year"] as const;
export type CustomUnit = (typeof CUSTOM_UNITS)[number];

const FIXED: Record<Exclude<Preset, "never" | "custom">, Repeat> = {
  weekly: { unit: "week", interval: 1 },
  biweekly: { unit: "week", interval: 2 },
  monthly: { unit: "month", interval: 1 },
  quarterly: { unit: "month", interval: 3 },
  yearly: { unit: "year", interval: 1 },
};

/** The frequency a preset stands for; null for "never". */
export function frequencyOf(
  preset: Preset,
  custom: { interval: string; unit: CustomUnit },
): Repeat | null {
  if (preset === "never") return null;
  if (preset === "custom") {
    const interval = Math.max(1, Math.min(1000, Math.floor(Number(custom.interval)) || 1));
    return { unit: custom.unit, interval };
  }
  return FIXED[preset];
}

/** The preset (and custom values) that show a stored frequency. */
export function presetOf(frequency: Frequency): {
  preset: Preset;
  custom: { interval: string; unit: CustomUnit };
} {
  if (frequency.unit === "once") {
    return { preset: "never", custom: { interval: "1", unit: "month" } };
  }
  const unit = frequency.unit;
  for (const [preset, fixed] of Object.entries(FIXED)) {
    if (fixed.unit === unit && fixed.interval === frequency.interval) {
      return { preset: preset as Preset, custom: { interval: "1", unit: "month" } };
    }
  }
  return { preset: "custom", custom: { interval: String(frequency.interval), unit } };
}
