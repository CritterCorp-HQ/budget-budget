import type { Api } from "@budget-budget/server/api";
import { hc } from "hono/client";

export const api = hc<Api>("/api");
