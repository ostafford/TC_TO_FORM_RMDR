import { fileURLToPath } from "node:url";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import type { Sandbox } from "../shared/start.js";

/** Bring the sandbox's new, empty database up to date. Returns how many migrations ran. */
export async function migrate(sandbox: Sandbox): Promise<number> {
  const db = await sandbox.database("DB");
  const migrations = await readD1Migrations(fileURLToPath(new URL("../../migrations", import.meta.url)));
  for (const { queries } of migrations) await db.batch(queries.map((sql) => db.prepare(sql)));
  return migrations.length;
}
