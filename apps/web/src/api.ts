import type { Api } from "@app-template/server/api";
import { hc } from "hono/client";

export const api = hc<Api>("/api");
