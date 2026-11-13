import { loadConfig } from "../config.ts";
import { createDatabase } from "./client.ts";
import { runMigrations } from "./migrate.ts";

const { db, close } = createDatabase(loadConfig().DATABASE_URL);
await runMigrations(db);
await close();
console.log("Migrations applied.");
