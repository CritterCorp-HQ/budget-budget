import { addMonths, type MonthKey } from "./month.ts";

export type ReportPreset =
  | "default"
  | "thisMonth"
  | "last3"
  | "last6"
  | "last12"
  | "last24"
  | "thisYear"
  | "lastYear";

/**
 * The month range of a preset, relative to the current month. "Last N months" are the N months
 * ending with the current one; "default" is the six full months before plus the current month.
 */
export function presetRange(
  preset: ReportPreset,
  current: MonthKey,
): { from: MonthKey; to: MonthKey } {
  const year = Number(current.slice(0, 4));
  switch (preset) {
    case "default":
      return { from: addMonths(current, -6), to: current };
    case "thisMonth":
      return { from: current, to: current };
    case "last3":
      return { from: addMonths(current, -2), to: current };
    case "last6":
      return { from: addMonths(current, -5), to: current };
    case "last12":
      return { from: addMonths(current, -11), to: current };
    case "last24":
      return { from: addMonths(current, -23), to: current };
    case "thisYear":
      return { from: `${year}-01` as MonthKey, to: current };
    case "lastYear":
      return { from: `${year - 1}-01` as MonthKey, to: `${year - 1}-12` as MonthKey };
  }
}
