/**
 * Swapping the app while its database stays (`sandbox/shared/start.ts`), and
 * comparing the records before and after a change to it
 * (`sandbox/shared/records.ts`), on tiny apps (#181).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startClock } from "../sandbox/shared/clock.js";
import { damage, readRecords } from "../sandbox/shared/records.js";
import { startSandbox, type Sandbox } from "../sandbox/shared/start.js";
import { app, start } from "./tiny-app.js";

const DB = { d1_databases: [{ binding: "DB", database_name: "tiny", database_id: "tiny-only" }] };
const EVERY_MINUTE = { triggers: { crons: ["* * * * *"] } };

/** Says its name and how many notes there are, and adds one at each cron run. */
const notes = (name: string) => `
let runs = 0;
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/out") await fetch("https://" + "${name}" + ".example").catch(() => {});
    const { n } = await env.DB.prepare("SELECT count(*) AS n FROM notes").first();
    return Response.json({ name: "${name}", greeting: env.GREETING, notes: n, runs });
  },
  async scheduled(_, env) {
    runs++;
    await env.DB.prepare("INSERT INTO notes (text) VALUES ('${name}')").run();
  },
};`;

async function startOld() {
  const sandbox = await start(app(notes("old"), { ...DB, ...EVERY_MINUTE }), { GREETING: "hi" }, { DB: "tiny-only" });
  await (await sandbox.database("DB")).prepare("CREATE TABLE notes (text TEXT)").run();
  return sandbox;
}

describe("swapping the app", { timeout: 30_000 }, () => {
  it("runs the new app on the old one's database, with the same settings, clock and locks", async () => {
    const sandbox = await startOld();
    const clock = startClock(sandbox, 0);
    await clock.goTo(120);
    await sandbox.fetch("/out");
    expect(await (await sandbox.fetch("/")).json()).toEqual({ name: "old", greeting: "hi", notes: 2, runs: 2 });

    await sandbox.swap(app(notes("new"), { ...DB, ...EVERY_MINUTE }));
    await clock.goTo(180);
    // The app's own memory goes, as it does in a real deploy.
    expect(await (await clock.fetch("/")).json()).toEqual({ name: "new", greeting: "hi", notes: 3, runs: 1 });
    await sandbox.fetch("/out");
    expect(sandbox.blocked).toEqual(["old.example", "new.example"]);
  });

  it("refuses a new app with a setting that isn't the sandbox's own, and keeps the old one running", async () => {
    const sandbox = await startOld();
    await expect(sandbox.swap(app(notes("new"), { ...DB, vars: { REAL_KEY: "real-key-1" } }))).rejects.toThrow("REAL_KEY");
    expect(await (await sandbox.fetch("/")).json()).toMatchObject({ name: "old" });
  });

  it("stops the clock when the new app has a cron it can't play", async () => {
    const sandbox = await startOld();
    const clock = startClock(sandbox, 0);
    await sandbox.swap(app(notes("new"), { ...DB, triggers: { crons: ["0 * * * *"] } }));
    await expect(clock.goTo(60)).rejects.toThrow('The clock can only play the cron "* * * * *", but the config has: 0 * * * *.');
  });
});

describe("comparing the records", { timeout: 30_000 }, () => {
  // One for all of them, as starting it is the slow part.
  let sandbox: Sandbox;
  beforeAll(async () => void (sandbox = await startSandbox({ configPath: app(notes("old"), DB), settings: {}, databases: { DB: "tiny-only" } })));
  afterAll(() => sandbox?.stop());

  /** Two tables with records, then `sql`: what it did to them. */
  async function after(...sql: string[]) {
    const db = await sandbox.database("DB");
    const run = (all: string[]) => db.batch(all.map((s) => db.prepare(s)));
    await run([
      ...["notes", "added", '"odd ""name"'].map((table) => `DROP TABLE IF EXISTS ${table}`),
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT, size)",
      "INSERT INTO notes VALUES (1, 'one', 5), (2, 'two', NULL), (3, 'three', 7)",
      'CREATE TABLE "odd ""name" ("a b" TEXT)',
      `INSERT INTO "odd ""name" VALUES ('same'), ('same')`,
    ]);
    const before = await readRecords(db);
    await run(sql);
    const now = await readRecords(db);
    return { counts: [...now].map(([table, { rows }]) => [table, rows.length]), damage: damage(before, now) };
  }

  it("finds nothing wrong with new tables, columns and records, or a table built again", async () => {
    const { counts, damage } = await after(
      "CREATE TABLE added (id INTEGER)",
      "ALTER TABLE notes ADD COLUMN extra TEXT DEFAULT 'x'",
      "INSERT INTO notes (id, text) VALUES (4, 'four')",
      "CREATE TABLE copy (size, text TEXT, id INTEGER PRIMARY KEY)",
      "INSERT INTO copy SELECT size, text, id FROM notes",
      "DROP TABLE notes",
      "ALTER TABLE copy RENAME TO notes",
    );
    expect(damage).toEqual([]);
    expect(Object.fromEntries(counts)).toEqual({ added: 0, notes: 4, 'odd "name': 2 });
  });

  it.each([
    ["a record is lost", "DELETE FROM notes WHERE id = 2", "notes: 1 of its 3 records was lost or changed (3 before, 2 after)."],
    ["a record is lost and another added", "UPDATE notes SET id = 9 WHERE id = 1", "notes: 1 of its 3 records was lost or changed (3 before, 3 after)."],
    ["values change", "UPDATE notes SET size = 8 WHERE size IS NOT NULL", "notes: 2 of its 3 records were lost or changed (3 before, 3 after)."],
    ["a value is filled in", "UPDATE notes SET size = 0 WHERE size IS NULL", "notes: 1 of its 3 records was lost or changed (3 before, 3 after)."],
    ["a number becomes text", "UPDATE notes SET size = '5' WHERE id = 1", "notes: 1 of its 3 records was lost or changed (3 before, 3 after)."],
    ["one of two equal records is lost", 'DELETE FROM "odd ""name" WHERE rowid = 1', 'odd "name: 1 of its 2 records was lost or changed (2 before, 1 after).'],
    ["a column goes", "ALTER TABLE notes DROP COLUMN size", "notes: its column size is gone."],
    ["a table goes", "DROP TABLE notes", "notes: the table is gone, with its 3 records."],
  ])("names the table when %s", async (_what, sql, problem) => {
    expect((await after(sql)).damage).toEqual([problem]);
  });
});
