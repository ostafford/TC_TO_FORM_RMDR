/** `npm run sandbox:upgrade` as a person runs it (#181), in a copy of the repo. It fetches the live commit from GitHub. */
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, migrateAndCompare, readMigrations } from "../sandbox/app/database.js";
import { DATABASES, SETTINGS } from "../sandbox/app/settings.js";
import { startSandbox } from "../sandbox/shared/start.js";
import { replaceIn, runInCopy } from "./sandbox-copy.js";

describe("npm run sandbox:upgrade", { timeout: 120_000 }, () => {
  it("goes live in the middle of the night, and everyone still gets the same messages", async () => {
    const { status, output } = await runInCopy("sandbox:upgrade", (copy) => {
      // Only the new app says these, so they tell the two apart.
      replaceIn(join(copy, "src/messages/escalation.ts"), "Each was reminded at least", "NEW APP: each was reminded at least");
      replaceIn(join(copy, "src/messages/reminder.ts"), "👋", "NEW APP");
      writeFileSync(join(copy, "migrations/9999_made_up.sql"), "CREATE TABLE made_up (id INTEGER);");
    });
    expect(status, output).toBe(0);
    expect(output).toMatch(/The live app is [0-9a-f]{7}, with \d+ migrations\./);
    expect(output).toMatch(/10:00 PM +The new migrations? runs?: .*9999_made_up\.sql\n/);
    expect(output).toMatch(/\n +\| shifts +8 records before, 8 after\n/);
    // The breaks and deleted Shifts (#184).
    expect(output).toMatch(/\n +\| manual_breaks +1 records before, 1 after\n/);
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
          'Finn +5:30 PM "still clocked in" Reminder',
          "Gus +nothing",
          "Hugo +7:01 PM Reminder",
          "Sam +7:00 AM Escalation Summary naming Mia",
          "Priya +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia, Ella, Finn, Hugo",
          "Olive +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia, Ella, Finn, Hugo",
          "Ben +nothing",
        ].join("\\n +") + "\\n\\n✓",
      ),
    );
  });

  it("stops at 10:00 PM, naming the table, when a migration loses a record", async () => {
    const { status, output } = await runInCopy("sandbox:upgrade", (copy) =>
      writeFileSync(join(copy, "migrations/9999_made_up.sql"), "DELETE FROM shift_segments WHERE time_activity_id = 'Mia-shift-1';"),
    );
    expect(status).not.toBe(0);
    expect(output).toMatch(/9:30 PM +Mia's Escalation is due/);
    expect(output).toContain("At 10:00 PM, the new migrations damaged what the live app had saved:\nshift_segments: 1 of its 8 records was lost or changed (8 before, 7 after).");
    expect(output).toMatch(/\nshifts +8 records before, 8 after\n/);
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
