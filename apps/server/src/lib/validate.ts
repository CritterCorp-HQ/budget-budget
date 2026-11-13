import { validator } from "hono/validator";
import type { z } from "zod";

/** JSON body validator for Hono routes: 400 `{ error: "invalid_request", issues }` on failure. */
export function jsonBody<T extends z.ZodType>(schema: T) {
  return validator("json", (value, c) => {
    const result = schema.safeParse(value);
    if (!result.success) {
      return c.json({ error: "invalid_request" as const, issues: result.error.issues }, 400);
    }
    return result.data as z.output<T>;
  });
}

/** Query string validator: 400 `{ error: "invalid_request", issues }` on failure. */
export function queryParams<T extends z.ZodType>(schema: T) {
  return validator("query", (value, c) => {
    const result = schema.safeParse(value);
    if (!result.success) {
      return c.json({ error: "invalid_request" as const, issues: result.error.issues }, 400);
    }
    return result.data as z.output<T>;
  });
}
