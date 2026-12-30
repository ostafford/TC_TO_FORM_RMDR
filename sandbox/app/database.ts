import { fileURLToPath } from "node:url";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { damage, readRecords } from "../shared/records.js";
import type { Sandbox } from "../shared/start.js";

type Migration = Awaited<ReturnType<typeof readD1Migrations>>[number];

/** The migrations in a folder, in order: this repo's own, unless another is named. */
export const readMigrations = (folder = fileURLToPath(new URL("../../migrations", import.meta.url))): Promise<Migration[]> => readD1Migrations(folder);

/** Run these on the sandbox's database, in order. */
export async function migrate(sandbox: Sandbox, migrations: Migration[]): Promise<void> {
  const db = await sandbox.database("DB");
  for (const { name, queries } of migrations) {
    try {
      await db.batch(queries.map((sql) => db.prepare(sql)));
    } catch (e) {
      throw new Error(`The migration ${name} failed: ${(e as Error).message}`);
    }
  }
}

/** Run these on a database in use. Says how many records each table had before and after, and throws if one lost any or had a value changed. */
export async function migrateAndCompare(sandbox: Sandbox, migrations: Migration[]): Promise<string[]> {
  const db = await sandbox.database("DB");
  const before = await readRecords(db);
  await migrate(sandbox, migrations);
  const after = await readRecords(db);
  const width = Math.max(...[...after.keys()].map((table) => table.length));
  const counts = [...after].map(([table, { rows }]) => {
    const had = before.get(table)?.rows.length;
    return `${table.padEnd(width)}  ${had === undefined ? `new, ${rows.length} records` : `${had} records before, ${rows.length} after`}`;
  });
  const problems = damage(before, after);
  if (problems.length) throw new Error(["the new migrations damaged what the live app had saved:", ...problems, "", "Every table:", ...counts].join("\n"));
  return counts;
}
