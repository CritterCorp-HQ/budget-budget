import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BusyError, type Updater } from "./updater.ts";

/**
 * Minimal HTTP API, reachable only inside the Compose network:
 *   GET  /health  — liveness, no auth (Docker healthcheck)
 *   GET  /status  — UpdaterStatus
 *   POST /check   — pull and compare, responds with UpdaterStatus
 *   POST /update  — start an update, 202
 */
export function createUpdaterServer(updater: Updater, token: string) {
  const expected = Buffer.from(`Bearer ${token}`);

  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && req.url === "/health") {
      return send(200, { status: "ok" });
    }

    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      return send(401, { error: "unauthorized" });
    }

    try {
      if (req.method === "GET" && req.url === "/status") {
        return send(200, updater.status());
      }
      if (req.method === "POST" && req.url === "/check") {
        return send(200, await updater.check());
      }
      if (req.method === "POST" && req.url === "/update") {
        void updater.startUpdate();
        return send(202, updater.status());
      }
      return send(404, { error: "not_found" });
    } catch (error) {
      if (error instanceof BusyError) {
        return send(409, { error: "busy", message: error.message });
      }
      return send(500, { error: "internal", message: String(error) });
    }
  });
}
