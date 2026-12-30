/** Compares what's in a database before and after a change to it, such as its migrations. */
import type { Sandbox } from "./start.js";

type Database = Awaited<ReturnType<Sandbox["database"]>>;

/** Each table's columns, and its rows with their values as SQL writes them, so 5 and '5' differ. */
export type Records = Map<string, { columns: string[]; rows: string[][] }>;

const name = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
const records = (n: number) => `${n} record${n === 1 ? "" : "s"}`;

/** Every table of the app's own, in name order. */
export async function readRecords(db: Database): Promise<Records> {
  const { results: tables } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>();
  const all: Records = new Map();
  for (const { name: table } of tables) {
    // SQLite's, Cloudflare's, and Wrangler's list of the migrations that ran.
    if (/^(sqlite_|_cf_|d1_migrations$)/.test(table)) continue;
    const { results: info } = await db.prepare(`PRAGMA table_info(${name(table)})`).all<{ name: string }>();
    const columns = info.map((c) => c.name);
    const values = columns.map((c, i) => `quote(${name(c)}) AS c${i}`).join(", ");
    const { results } = await db.prepare(`SELECT ${values} FROM ${name(table)}`).all<Record<string, string>>();
    all.set(table, { columns, rows: results.map((row) => columns.map((_, i) => row[`c${i}`]!)) });
  }
  return all;
}

/** Each table that lost a record, or a value it had, in words. New tables, columns and records are fine. */
export function damage(before: Records, after: Records): string[] {
  const problems: string[] = [];
  for (const [table, { columns, rows }] of before) {
    const now = after.get(table);
    if (!now) {
      problems.push(`${table}: the table is gone, with its ${records(rows.length)}.`);
      continue;
    }
    const gone = columns.filter((c) => !now.columns.includes(c));
    if (gone.length) {
      problems.push(`${table}: its column${gone.length > 1 ? "s" : ""} ${gone.join(", ")} ${gone.length > 1 ? "are" : "is"} gone.`);
      continue;
    }
    // Counted, as a table without a key can hold two equal records.
    const left = new Map<string, number>();
    for (const row of now.rows) {
      const key = JSON.stringify(columns.map((c) => row[now.columns.indexOf(c)]));
      left.set(key, (left.get(key) ?? 0) + 1);
    }
    let missing = 0;
    for (const row of rows) {
      const key = JSON.stringify(row);
      const n = left.get(key) ?? 0;
      if (n) left.set(key, n - 1);
      else missing++;
    }
    if (missing) {
      problems.push(`${table}: ${missing} of its ${records(rows.length)} ${missing > 1 ? "were" : "was"} lost or changed (${rows.length} before, ${now.rows.length} after).`);
    }
  }
  return problems;
}
