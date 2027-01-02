/** `npm run sandbox:upgrade` as a person runs it (#181), in a copy of the repo. It fetches the live commit from GitHub. */
import { beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPANY } from "../sandbox/app/company.js";
import { migrate, migrateAndCompare, readMigrations } from "../sandbox/app/database.js";
import { DATABASES, SETTINGS } from "../sandbox/app/settings.js";
import { LIVE_COMMIT } from "../sandbox/app/live.js";
import { checkOut } from "../sandbox/shared/checkout.js";
import { startSandbox } from "../sandbox/shared/start.js";
import { replaceIn, runInCopy } from "./sandbox-copy.js";

/** Who is in today's company but not yet in the live commit's, so sits every rehearsal out until the next go-live (#192). */
let waiting: string[];

beforeAll(() => {
  const folder = mkdtempSync(join(tmpdir(), "sandbox-live-company-"));
  try {
    checkOut(LIVE_COMMIT, ["sandbox"], [fileURLToPath(new URL("..", import.meta.url)), "https://github.com/ostafford/TC_TO_FORM_RMDR"], folder);
    const live = readFileSync(join(folder, "sandbox/app/company.ts"), "utf8");
    waiting = COMPANY.map((p) => p.firstName).filter((name) => !live.includes(`firstName: "${name}"`));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 90_000);

/** How many records the live app saves, with Ruby's added once she's live. */
const saved = (others: number, rubys: number) => others + (waiting.includes("Ruby") ? 0 : rubys);

/** The lines naming who is left out at the start, and the list of them at the end. */
const leftOutLines = (names: string[]) => names.map((name) => ` +${name}: the live commit's story doesn't have them\\n`).join("");
const leftOutAtTheEnd = (...others: string[]) => `\\nLeft out, so not tried against the waiting migrations: ${others.join(", ")}\\n\\n✓`;

describe("npm run sandbox:upgrade", { timeout: 120_000 }, () => {
  it("goes live in the middle of the night, and everyone still gets the same messages", async () => {
    const { status, output } = await runInCopy("sandbox:upgrade", (copy) => {
      // Only the new app says these, so they tell the two apart.
      replaceIn(join(copy, "src/messages/escalation.ts"), "Each was reminded at least", "NEW APP: each was reminded at least");
      replaceIn(join(copy, "src/messages/reminder.ts"), "👋", "NEW APP");
      writeFileSync(join(copy, "migrations/9999_made_up.sql"), "CREATE TABLE made_up (id INTEGER);");
    });
    expect(status, output).toBe(0);
    if (waiting.length) {
      expect(output).toMatch(new RegExp(`\\nLeft out until the next go-live, [^\\n]*:\\n${leftOutLines(waiting)}\\n`));
      expect(output).toMatch(new RegExp(leftOutAtTheEnd(...waiting)));
    } else expect(output).not.toContain("Left out");
    expect(output).toMatch(/The live app is [0-9a-f]{7}, with \d+ migrations\./);
    expect(output).toMatch(/10:00 PM +The new migrations? runs?: .*9999_made_up\.sql\n/);
    expect(output).toMatch(new RegExp(`\\n +\\| shifts +${saved(8, 1)} records before, ${saved(8, 1)} after\\n`));
    // The breaks and deleted Shifts (#184).
    expect(output).toMatch(new RegExp(`\\n +\\| manual_breaks +${saved(1, 1)} records before, ${saved(1, 1)} after\\n`));
    expect(output).toMatch(/\n +\| deleted_records +2 records before, 2 after\n/);
    expect(output).toMatch(/\n +\| made_up +new, 0 records\n/);
    expect(output).toMatch(/10:00 PM +The live app carries on, on the changed database\n/);
    expect(output).toMatch(/10:05 PM +The new app takes over\n/);
    // Webhooks reach both apps on the changed database.
    expect(output).toMatch(/10:02 PM +Sam clocks in\n[^]*10:05 PM[^]*10:06 PM +Olive clocks in\n[^]*10:10 PM +Sam clocks out\n[^]*10:15 PM +Sam sends the Compliance Form\n/);

    // So do breaks, deletes and Shifts added back.
    expect(output).toMatch(/10:03 PM +Sam starts a break\n[^]*10:04 PM +Priya has the Shift added back by an Admin\n[^]*10:05 PM[^]*10:07 PM +Sam starts a break\n[^]*10:12 PM +Olive has the Shift added back by an Admin\n/);

    // The live app's Reminders, and the new app's Escalation Summary.
    expect(output.match(/Hi \w+ 👋/g)).toHaveLength(6);
    expect(output.match(/NEW APP/g)).toHaveLength(2);
    expect(output).toMatch(/Priya and Olive get the Escalation Summary naming Mia, Ella, Finn, Hugo:\n(?: +\|.*\n)+ +\| NEW APP: each was reminded at least 11 hours 59 minutes ago\.\n/);
    expect(output).toMatch(/Sam gets the Escalation Summary naming Mia:\n(?: +\|.*\n)+ +\| NEW APP: each was reminded at least 13 hours 30 minutes ago\.\n/);
    expect(output.slice(output.indexOf("Who got what:"))).toMatch(
      new RegExp(
        [
          "Mia +5:30 PM Reminder",
          "Noah +nothing",
          "Ava +5:30 PM Reminder",
          "Leo +1:30 PM Reminder",
          "Ella +5:30 PM Reminder",
          ...(waiting.includes("Ruby") ? [] : ["Ruby +nothing"]),
          'Finn +5:30 PM "still clocked in" Reminder',
          "Gus +nothing",
          "Hugo +7:01 PM Reminder",
          "Sam +7:00 AM Escalation Summary naming Mia",
          "Priya +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia, Ella, Finn, Hugo",
          "Olive +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia, Ella, Finn, Hugo",
          "Ben +nothing",
        ].join("\\n +") + "\\n\\n" + (waiting.length ? "" : "✓"),
      ),
    );
  });

  it("stops at 10:00 PM, naming the table, when a migration loses a record", async () => {
    const { status, output } = await runInCopy("sandbox:upgrade", (copy) =>
      writeFileSync(join(copy, "migrations/9999_made_up.sql"), "DELETE FROM shift_segments WHERE time_activity_id = 'Mia-shift-1';"),
    );
    expect(status).not.toBe(0);
    expect(output).toMatch(/9:30 PM +Mia's Escalation is due/);
    const [segments, shifts] = [saved(8, 2), saved(8, 1)];
    expect(output).toContain(`At 10:00 PM, the new migrations damaged what the live app had saved:\nshift_segments: 1 of its ${segments} records was lost or changed (${segments} before, ${segments - 1} after).`);
    expect(output).toMatch(new RegExp(`\\nshifts +${shifts} records before, ${shifts} after\\n`));
    expect(output).not.toContain("carries on");
  });

  // Together, as each plays a whole night.
  it("passes a message changed on purpose before it's live, and still fails one nobody meant to change", async () => {
    /** Other words in both messages Leo brings, and the Reminder 5 minutes later, in the app and the story alike. */
    const onPurpose = (copy: string) => {
      const [escalation, reminder, env, story, company] = ["src/messages/escalation.ts", "src/messages/reminder.ts", "src/env.ts", "sandbox/app/story.ts", "sandbox/app/company.ts"].map((f) => join(copy, f)) as [string, string, string, string, string];
      for (const file of [escalation, story]) replaceIn(file, "MISSING COMPLIANCE FORM\\n", "FORM NOT SENT\\n");
      for (const file of [reminder, story]) replaceIn(file, "We haven't received your form for this shift yet.", "Your form for this shift is missing.");
      replaceIn(env, 'whole("GRACE_PERIOD_MINUTES")', 'whole("GRACE_PERIOD_MINUTES") + 5');
      writeFileSync(company, readFileSync(company, "utf8").replace(/at: "(1|5):30 PM", message/g, 'at: "$1:35 PM", message'));
    };
    const [passes, fails] = await Promise.all([
      runInCopy("sandbox:upgrade", onPurpose),
      runInCopy("sandbox:upgrade", (copy) => {
        onPurpose(copy);
        replaceIn(join(copy, "src/messages/escalation.ts"), "MISSING COMPLIANCE FORMS (", "FORMS NOT SENT (");
      }),
    ]);

    expect(passes.status, passes.output).toBe(0);
    // The live app plays the day, so none of it shows. What it does say changes at each go-live.
    expect(passes.output).toMatch(/PM +Leo gets the Reminder:\n/);
    expect(passes.output).toMatch(/PM +Priya and Olive get the Escalation about Leo:\n/);
    expect(passes.output).not.toMatch(/FORM NOT SENT|Your form for this shift is missing|[15]:35 PM/);
    expect(passes.output).toMatch(/7:00 AM +Priya and Olive get the Escalation Summary naming Mia, Ella, Finn, Hugo:\n/);

    expect(fails.status).not.toBe(0);
    expect(fails.output).toMatch(/10:05 PM +The new app takes over\n/);
    expect(fails.output).toContain("Priya: the message at 7:00 AM isn't the Escalation Summary naming Mia, Ella, Finn, Hugo.\n| FORMS NOT SENT (4)\n");
  });

  // Both kinds of #192, together for the same reason.
  it("leaves out whoever the two stories can't agree on, saying so, and still fails a message nobody meant to change", async () => {
    const change = (copy: string) => {
      // Quiet Hours an hour later: Escalations due at 9:30 PM now go out that night, but the live app holds them.
      replaceIn(join(copy, "src/escalation/quietHours.ts"), "from: 21 * 60", "from: 22 * 60");
      const company = join(copy, "sandbox/app/company.ts");
      const [mia, ella, finn] = ["Mia", "Ella", "Finn"].map((name) => `{ at: "9:30 PM", message: "Escalation", about: "${name}", shift: "9:00 am – 5:00 pm" },`);
      replaceIn(company, '{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: { Mia: "9:00 am – 5:00 pm" } }', mia!);
      for (const admin of ["Priya", "Olive"]) {
        const [before, after] = readFileSync(company, "utf8").split(`firstName: "${admin}"`) as [string, string];
        const held = '{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: HELD_FOR_ADMINS }';
        writeFileSync(company, `${before}firstName: "${admin}"${after.replace(held, `${mia}${ella}${finn}{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: { Hugo: "9:00 am – 5:00 pm" } }`)}`);
      }
      // Someone the live app would remind, though today's story says it shouldn't, and an Admin the live app would message.
      replaceIn(
        company,
        "export const COMPANY: Person[] = [",
        `export const COMPANY: Person[] = [
          { userId: 601, firstName: "Zoe", lastName: "Fresh", directManager: "Sam", day: [{ at: "9:00 AM", does: "clocks in" }, { at: "5:00 PM", does: "clocks out" }] },
          { userId: 602, firstName: "Zane", lastName: "Newcomer", role: "Admin" },`,
      );
    };
    const [passes, fails] = await Promise.all([
      runInCopy("sandbox:upgrade", change),
      runInCopy("sandbox:upgrade", (copy) => {
        change(copy);
        replaceIn(join(copy, "src/messages/escalation.ts"), "MISSING COMPLIANCE FORMS (", "FORMS NOT SENT (");
      }),
    ]);

    expect(passes.status, passes.output).toBe(0);
    for (const { output } of [passes, fails]) {
      expect(output).toMatch(
        new RegExp(
          `\\nLeft out until the next go-live, so their stories aren't tried against the waiting migrations:\\n${leftOutLines(["Zoe", "Zane", ...waiting])}(?: +(?:Mia|Ella|Finn): a message about them moved from one side of 10:05 PM to the other\\n){3}\\n`,
        ),
      );
    }
    expect(passes.output).not.toMatch(/(Zoe|Zane|Mia|Ella|Finn) (gets|clocks)/);
    expect(passes.output).toMatch(/7:00 AM +Priya and Olive get the Escalation Summary naming Hugo:\n/);
    expect(passes.output).toMatch(new RegExp(leftOutAtTheEnd("Zoe", "Zane", ...waiting, "Mia", "Ella", "Finn")));

    expect(fails.status).not.toBe(0);
    expect(fails.output).toContain("Priya: the message at 7:00 AM isn't the Escalation Summary naming Hugo.\n| FORMS NOT SENT (1)\n");
  });

  it("leaves out someone whose messages a fix dropped, though their day is the same, and still fails a message nobody meant to change", async () => {
    const change = (copy: string) => {
      // The new app ignores a Shift an Admin adds back, so Hugo gets nothing and nobody hears about him.
      replaceIn(join(copy, "src/webhook/timeActivity.ts"), '"auto_clock_out", "admin_add"', '"auto_clock_out"');
      const company = join(copy, "sandbox/app/company.ts");
      replaceIn(company, 'gets: [{ at: "7:01 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }],', "gets: [],");
      replaceIn(company, '  Hugo: "9:00 am – 5:00 pm",\n', "");
    };
    const [passes, fails] = await Promise.all([
      runInCopy("sandbox:upgrade", change),
      runInCopy("sandbox:upgrade", (copy) => {
        change(copy);
        replaceIn(join(copy, "src/messages/escalation.ts"), "MISSING COMPLIANCE FORMS (", "FORMS NOT SENT (");
      }),
    ]);

    expect(passes.status, passes.output).toBe(0);
    expect(passes.output).toMatch(new RegExp(`\\nLeft out until the next go-live, [^\\n]*:\\n${leftOutLines(waiting)} +Hugo: a message about them was added or dropped\\n\\n`));
    expect(passes.output).not.toMatch(/Hugo (gets|clocks)/);
    expect(passes.output).toMatch(/7:00 AM +Priya and Olive get the Escalation Summary naming Mia, Ella, Finn:\n/);
    expect(passes.output).toMatch(new RegExp(leftOutAtTheEnd(...waiting, "Hugo")));

    expect(fails.status).not.toBe(0);
    expect(fails.output).toContain("Priya: the message at 7:00 AM isn't the Escalation Summary naming Mia, Ella, Finn.\n| FORMS NOT SENT (3)\n");
  });
});

it("goes live with no migration waiting", { timeout: 30_000 }, async () => {
  const sandbox = await startSandbox({ configPath: fileURLToPath(new URL("../sandbox/app/wrangler.jsonc", import.meta.url)), settings: SETTINGS, databases: DATABASES });
  try {
    await migrate(sandbox, await readMigrations());
    const lines = await migrateAndCompare(sandbox, []);
    expect(lines.join("\n")).toMatch(/^shifts +0 records before, 0 after$/m);
  } finally {
    await sandbox.stop();
  }
});
