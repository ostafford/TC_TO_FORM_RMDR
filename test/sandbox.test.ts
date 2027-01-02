/**
 * `npm run sandbox` as a person runs it (#175, #177, #179, #184), in a copy of the repo, so a
 * test can plant a `.dev.vars` without touching a real one.
 */
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { migrate, readMigrations } from "../sandbox/app/database.js";
import { DATABASES, SETTINGS } from "../sandbox/app/settings.js";
import { person, type Gets } from "../sandbox/app/company.js";
import { expected, playCompany } from "../sandbox/app/story.js";
import { play } from "../sandbox/shared/play.js";
import { startSandbox, type Sandbox } from "../sandbox/shared/start.js";
import { reminderShiftEnded } from "../src/messages/reminder.js";
import { replaceIn, runInCopy } from "./sandbox-copy.js";

const root = fileURLToPath(new URL("..", import.meta.url));

const sandbox = (change?: (copy: string) => void) => runInCopy("sandbox", change);

const withFile = (path: string, text: string) => sandbox((copy) => writeFileSync(join(copy, path), text));

/** Run with one piece of a file changed. */
const withChange = (path: string, from: string, to: string) => sandbox((copy) => replaceIn(join(copy, path), from, to));

const REAL_LOOKING = "CT_API_KEY='real-key-1'\nD1_DATABASE_ID='real-database-1'\nWHERE_TO_FIND='real-place-1'\n";

describe("npm run sandbox", { timeout: 60_000 }, () => {
  it("plays the whole company the same way twice, whatever a real .dev.vars says", async () => {
    // Together, as each plays a whole night: one after the other would leave little of the time limit on a slower machine.
    const [first, second] = await Promise.all([sandbox(), withFile(".dev.vars", REAL_LOOKING)]);
    expect(first.status, first.output).toBe(0);
    const shift = String.raw`\w{3} \d{1,2} \w{3,4}, 9:00 am – 5:00 pm`;
    const reminder = (at: string, name: string) => new RegExp(String.raw`${at} +${name} gets the Reminder:\n +\| Hi ${name} 👋\n +\|\n +\| We haven't received your form for this shift yet.`);

    // Mia never sends the form.
    expect(first.output).toMatch(/5:00 PM\s+Mia clocks out\n/);
    expect(first.output).toMatch(reminder("5:30 PM", "Mia"));
    expect(first.output.match(/Hi Mia/g)).toHaveLength(1);
    expect(first.output).toMatch(/9:30 PM\s+Mia's Escalation is due/);
    // Noah sends it in time, and Ava's webhook is lost.
    expect(first.output).toMatch(/5:10 PM\s+Noah sends the Compliance Form\n/);
    expect(first.output).not.toContain("Hi Noah");
    expect(first.output).toMatch(reminder("5:30 PM", "Ava"));
    expect(first.output).toMatch(/8:00 PM\s+Ava sends the Compliance Form, but its webhook never arrives/);
    // Leo finishes early, so his Escalation beats Quiet Hours. Priya gets it once.
    expect(first.output).toMatch(reminder("1:30 PM", "Leo"));
    expect(first.output).toMatch(/5:30 PM\s+Priya and Olive get the Escalation about Leo:\n +\| MISSING COMPLIANCE FORM\n +\|\n +\| Employee: Leo Placeholder\n/);
    expect(first.output).toContain("Reminded: 4 hours ago");
    // Ella's break is part of her one Shift.
    expect(first.output).toMatch(/12:30 PM\s+Ella starts a break\n[^]* 1:00 PM\s+Ella ends the break\n/);
    expect(first.output).toMatch(reminder("5:30 PM", "Ella"));
    expect(first.output.match(/Hi Ella/g)).toHaveLength(1);
    // Ruby's break, its records a second from hers, outlasts the Grace Period, and is part of her one Shift too.
    expect(first.output).toMatch(/12:15 PM\s+Ruby starts a break\n[^]* 1:00 PM\s+Ruby ends the break\n[^]* 5:10 PM\s+Ruby sends the Compliance Form\n/);
    expect(first.output).not.toContain("Hi Ruby");
    // Finn is told he's still clocked in, once.
    expect(first.output).toMatch(/5:30 PM +Finn gets the "still clocked in" Reminder:\n +\| Hi Finn 👋\n +\|\n +\| You're still clocked in, [^]*?Shift: \w{3} \d{1,2} \w{3,4}, 9:00 am, scheduled to end 5:00 pm\n/);
    expect(first.output).toMatch(/8:00 PM\s+Finn clocks out\n/);
    expect(first.output.match(/Hi Finn/g)).toHaveLength(1);
    // Gus's Shift is deleted, and so is Hugo's, but his comes back.
    expect(first.output).toMatch(/5:10 PM\s+Gus has the Shift deleted by an Admin\n/);
    expect(first.output).not.toContain("Hi Gus");
    expect(first.output).toMatch(/7:00 PM\s+Hugo has the Shift added back by an Admin\n/);
    expect(first.output).toMatch(reminder("7:01 PM", "Hugo"));
    expect(first.output.match(/Hi Hugo/g)).toHaveLength(1);
    // One Escalation Summary each: Sam's of Mia only.
    const summary = (count: number, names: string[], reminded: string) =>
      String.raw`:\n +\| MISSING COMPLIANCE FORMS \(${count}\)\n(?: +\|(?! -).*\n)+${names.map((name) => String.raw` +\| - ${name} · ${shift}\n`).join("")} +\|\n +\| Each was reminded at least ${reminded} ago\.\n`;
    expect(first.output).toMatch(new RegExp("7:00 AM +Sam gets the Escalation Summary naming Mia" + summary(1, ["Mia Example"], "13 hours 30 minutes")));
    expect(first.output).toMatch(
      new RegExp(
        "7:00 AM +Priya and Olive get the Escalation Summary naming Mia, Ella, Finn, Hugo" +
          summary(4, ["Mia Example", "Ella Invented", "Finn Fictional", "Hugo Dummy"], "11 hours 59 minutes"),
      ),
    );
    expect(first.output.match(/MISSING COMPLIANCE FORMS/g)).toHaveLength(2);
    expect(first.output).not.toMatch(/- (Ava|Noah|Leo|Ruby|Gus) /);

    expect(first.output.slice(first.output.indexOf("Who got what:"))).toMatch(
      new RegExp(
        [
          "Mia +5:30 PM Reminder",
          "Noah +nothing",
          "Ava +5:30 PM Reminder",
          "Leo +1:30 PM Reminder",
          "Ella +5:30 PM Reminder",
          "Ruby +nothing",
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

    expect(second.status, second.output).toBe(0);
    expect(second.output).not.toMatch(/real-\w+-1/);
    const story = (output: string) => output.slice(output.indexOf("Sandbox:")).replace(/\w{3} \d{1,2} \w{3,4}/g, "<day>");
    expect(story(second.output)).toBe(story(first.output));
  });

  it("stops before the story when a real setting would reach the app, naming it only", async () => {
    const { status, output } = await withFile("sandbox/app/.dev.vars", REAL_LOOKING);
    expect(status).not.toBe(0);
    expect(output).toContain("CT_API_KEY");
    expect(output).not.toMatch(/real-\w+-1/);
    expect(output).not.toContain("Mia");
  });

  it("stops before the story on another database id", async () => {
    const { status, output } = await withChange("sandbox/app/wrangler.jsonc", '"sandbox-only"', '"real-database-1"');
    expect(status).not.toBe(0);
    expect(output).toMatch(/\bDB\b/);
    expect(output).not.toContain("real-database-1");
    expect(output).not.toContain("Mia");
  });

  it.each([
    ["the Reminder comes early", 'GRACE_PERIOD_MINUTES: "30"', 'GRACE_PERIOD_MINUTES: "29"', "Leo: got a message at 1:29 PM that isn't in the story. (The Reminder is at 1:30 PM.)\n| Hi Leo"],
    ["the Reminder never comes", 'GRACE_PERIOD_MINUTES: "30"', 'GRACE_PERIOD_MINUTES: "300"', "Leo: should have got the Reminder at 1:30 PM, and nothing came."],
    ["Quiet Hours don't hold the Escalation", 'QUIET_HOURS_ENABLED: "true"', 'QUIET_HOURS_ENABLED: "false"', "Sam: got a message at 9:30 PM that isn't in the story.\n| MISSING COMPLIANCE FORM\n|\n| Employee: Mia Example"],
  ])("exits with an error when %s", async (_what, from, to, message) => {
    const { status, output } = await withChange("sandbox/app/settings.ts", from, to);
    expect(status).not.toBe(0);
    expect(output).toContain(message);
  });

  it.each([
    ["Noah forgets his form too", '{ at: "5:10 PM", does: "sends the Compliance Form" },', "", "Noah: got a message at 5:30 PM that isn't in the story.\n| Hi Noah"],
    ["nobody deletes Gus's Shift", '{ at: "5:10 PM", does: "has the Shift deleted by an Admin" },\n    ],', "],", "Gus: got a message at 5:30 PM that isn't in the story.\n| Hi Gus"],
    ["Finn has no Scheduled Shift", 'scheduled: { from: "9:00 AM", to: "5:00 PM" },', "", 'Finn: should have got the "still clocked in" Reminder at 5:30 PM, and nothing came.'],
    ["Ben comes back", 'role: "Admin", left: true }', 'role: "Admin" }', "Ben: got a message at 5:30 PM that isn't in the story.\n| MISSING COMPLIANCE FORM\n|\n| Employee: Leo Placeholder"],
  ])("names the person whose day changed, when %s", async (_what, from, to, message) => {
    const { status, output } = await withChange("sandbox/app/company.ts", from, to);
    expect(status).not.toBe(0);
    expect(output).toContain(message);
  });

  it("exits with an error when a message is about another Shift, though its name, words and minute are right", async () => {
    const { status, output } = await withChange("sandbox/app/company.ts", '{ at: "9:00 AM", does: "clocks in" },\n      { at: "1:00 PM"', '{ at: "9:05 AM", does: "clocks in" },\n      { at: "1:00 PM"');
    expect(status).not.toBe(0);
    expect(output).toContain("Leo: the message at 1:30 PM isn't the Reminder.\n| Hi Leo");
  });

  it("exits with an error when the app calls the real Connecteam", async () => {
    const { status, output } = await withChange("sandbox/app/worker.ts", "fetchImpl: connecteam.fetch, ", "");
    expect(status).not.toBe(0);
    expect(output).toContain("api.connecteam.com");
  });
});

describe("matching a message to the right Shift", () => {
  /** Midnight in Brisbane, 10 hours ahead of UTC. */
  const midnight = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day, -10) / 1000;
  /** Whether `text` passes as the message this person should get, in a story starting at this midnight. */
  const fits = async (who: string, gets: Gets, text: string, today = midnight(2026, 12, 31)) => {
    let now = today;
    const clock = { get now() { return now; }, goTo: async (time: number) => void (now = time), fetch: () => Promise.reject(new Error("Nothing to fetch.")) };
    const sent = [{ to: who, text }];
    const story = { people: [who], steps: [], expected: [expected(person(who), gets, today, today)], until: today };
    return play(story, { clock, newMessages: async () => sent.splice(0), show: String, say: () => {} }).then(() => true, () => false);
  };
  const wrong = ["Wed 30 Dec, 9:00 am – 5:00 pm", "Thu 31 Dec, 1:00 pm – 5:00 pm", "Thu 31 Dec, 9:00 am – 12:30 pm"];

  it.each<[string, string, Gets, (shift: string) => string]>([
    [
      "a Reminder",
      "Ella",
      { at: "5:30 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" },
      (shift) => `Hi Ella 👋\n\nWe haven't received your form for this shift yet.\n\nShift: ${shift}\nForm: Daily Safety Checklist`,
    ],
    [
      "an Escalation",
      "Priya",
      { at: "5:30 PM", message: "Escalation", about: "Ella", shift: "9:00 am – 5:00 pm" },
      (shift) => `MISSING COMPLIANCE FORM\n\nEmployee: Ella Invented\nShift: ${shift}\nForm: Daily Safety Checklist`,
    ],
    [
      "a line of an Escalation Summary",
      "Priya",
      { at: "7:00 AM tomorrow", message: "Escalation Summary", naming: { Leo: "9:00 am – 1:00 pm", Ella: "9:00 am – 5:00 pm" } },
      (shift) => `MISSING COMPLIANCE FORMS (2)\n\n- Leo Placeholder · Thu 31 Dec, 9:00 am – 1:00 pm\n- Ella Invented · ${shift}\n\nEach was reminded at least 12 hours ago.`,
    ],
  ])("%s: its day and both its times", async (_what, who, gets, text) => {
    expect(await fits(who, gets, text("Thu 31 Dec, 9:00 am – 5:00 pm"))).toBe(true);
    for (const shift of wrong) expect(await fits(who, gets, text(shift)), shift).toBe(false);
  });

  it('a "still clocked in" Reminder: its day, its start and its planned end', async () => {
    const gets: Gets = { at: "5:30 PM", message: "still clocked in Reminder", shift: "9:00 am, scheduled to end 5:00 pm" };
    const text = (shift: string) => `Hi Finn 👋\n\nYou're still clocked in, and we haven't received your form for this shift yet.\n\nShift: ${shift}\nForm: Daily Safety Checklist`;
    expect(await fits("Finn", gets, text("Thu 31 Dec, 9:00 am, scheduled to end 5:00 pm"))).toBe(true);
    for (const shift of ["Wed 30 Dec, 9:00 am, scheduled to end 5:00 pm", "Thu 31 Dec, 9:00 am, scheduled to end 6:00 pm", "Thu 31 Dec, 9:00 am – 5:00 pm"]) {
      expect(await fits("Finn", gets, text(shift)), shift).toBe(false);
    }
  });

  it("in every month, as the app writes it", async () => {
    for (let month = 1; month <= 12; month++) {
      const today = midnight(2027, month, 9);
      const shift = { startSeconds: today + 9 * 3600, endSeconds: today + 17 * 3600, timeZone: SETTINGS.TIME_ZONE };
      const text = reminderShiftEnded({ firstName: "Mia", shift, deploymentZone: SETTINGS.TIME_ZONE, formName: "Daily Safety Checklist", whereToFind: SETTINGS.WHERE_TO_FIND, escalationDelayMinutes: 240 });
      expect(await fits("Mia", { at: "5:30 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }, text, today), text).toBe(true);
    }
  });
});

it("plays every minute once and in order, from the first clock-in to 7:05 AM", { timeout: 60_000 }, async () => {
  const sandbox = await startSandbox({ configPath: join(root, "sandbox/app/wrangler.jsonc"), settings: SETTINGS, databases: DATABASES });
  try {
    await migrate(sandbox, await readMigrations());
    const played: number[] = [];
    const recorded: Sandbox = {
      ...sandbox,
      cron(cron, time) {
        expect(cron).toBe("* * * * *");
        played.push(time.getTime());
        return sandbox.cron(cron, time);
      },
    };
    await playCompany(recorded, () => {});
    const brisbane = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: SETTINGS.TIME_ZONE });
    expect(brisbane(played[0]!)).toBe("9:00:00 AM");
    expect(brisbane(played.at(-1)!)).toBe("7:05:00 AM");
    // 9:00 AM to 7:05 AM the next day, both included.
    expect(played).toEqual(Array.from({ length: 22 * 60 + 5 + 1 }, (_, i) => played[0]! + i * 60_000));
  } finally {
    await sandbox.stop();
  }
});

it("runs the app on the same runtime version and cron as the real one", () => {
  const [real, own] = ["wrangler.jsonc", "sandbox/app/wrangler.jsonc"].map((c) => unstable_readConfig({ config: join(root, c) }));
  expect(real!.triggers.crons).not.toEqual([]);
  expect(own!.triggers.crons).toEqual(real!.triggers.crons);
  expect(own!.compatibility_date).toBe(real!.compatibility_date);
  expect(own!.compatibility_flags).toEqual(real!.compatibility_flags);
});
