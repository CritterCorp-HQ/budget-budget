import { z } from "zod";

/** A signed amount in minor units (see ADR 0004). */
export const minorUnits = z.number().int().safe();

/** A real calendar date as `YYYY-MM-DD`. */
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "not a calendar date");
