/**
 * `npm run sandbox` as a person runs it (#175, #177, #179), in a copy of the repo, so a
 * test can plant a `.dev.vars` without touching a real one.
 */
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { migrate } from "../sandbox/app/database.js";
import { DATABASES, SETTINGS } from "../sandbox/app/settings.js";
import { playCompany } from "../sandbox/app/story.js";
import { startSandbox, type Sandbox } from "../sandbox/shared/start.js";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Runs the command in a fresh copy of the repo, once `change` has been at it. */
async function sandbox(change: (copy: string) => void = () => {}): Promise<{ status: number | null; output: string }> {
  const copy = mkdtempSync(join(tmpdir(), "sandbox-command-"));
  try {
    for (const path of ["package.json", "tsconfig.json", "wrangler.jsonc", "src", "migrations", "sandbox", "test/worker"]) {
      cpSync(join(root, path), join(copy, path), { recursive: true, filter: (from) => !/^\.(dev\.vars|env)/.test(basename(from)) });
    }
    symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "junction");
    change(copy);
    return await new Promise((resolve, reject) => {
      const run = spawn("npm", ["run", "sandbox"], { cwd: copy, shell: process.platform === "win32" });
      let output = "";
      run.stdout.on("data", (d) => (output += d));
      run.stderr.on("data", (d) => (output += d));
      run.on("error", reject).on("close", (status) => resolve({ status, output }));
    });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const withFile = (path: string, text: string) => sandbox((copy) => writeFileSync(join(copy, path), text));

/** Run with one piece of a file changed. */
const withChange = (path: string, from: string, to: string) =>
  sandbox((copy) => {
    const original = readFileSync(join(copy, path), "utf8");
    if (!original.includes(from)) throw new Error(`${path} no longer has ${from}`);
    writeFileSync(join(copy, path), original.replace(from, to));
  });

const REAL_LOOKING = "CT_API_KEY='real-key-1'\nD1_DATABASE_ID='real-database-1'\nWHERE_TO_FIND='real-place-1'\n";

describe("npm run sandbox", { timeout: 60_000 }, () => {
  it("plays the whole company the same way twice, whatever a real .dev.vars says", async () => {
    // Together, as each plays a whole night: one after the other would leave little of the time limit on a slower machine.
    const [first, second] = await Promise.all([sandbox(), withFile(".dev.vars", REAL_LOOKING)]);
    expect(first.status, first.output).toBe(0);
    const shift = String.raw`\w{3} \d{1,2} \w{3}, 9:00 am – 5:00 pm`;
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
    // One Escalation Summary each, of Mia only.
    expect(first.output).toMatch(/7:00 AM\s+Priya, Olive and Sam get the Escalation Summary naming Mia:/);
    expect(first.output.match(/MISSING COMPLIANCE FORMS \(1\)/g)).toHaveLength(1);
    expect(first.output).toMatch(new RegExp(`- Mia Example · ${shift}`));
    expect(first.output).not.toMatch(/- (Ava|Noah|Leo) /);
    expect(first.output).toContain("Each was reminded at least 13 hours 30 minutes ago.");

    expect(first.output.slice(first.output.indexOf("Who got what:"))).toMatch(
      new RegExp(
        [
          "Mia +5:30 PM Reminder",
          "Noah +nothing",
          "Ava +5:30 PM Reminder",
          "Leo +1:30 PM Reminder",
          "Sam +7:00 AM Escalation Summary naming Mia",
          "Priya +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia",
          "Olive +5:30 PM Escalation about Leo, 7:00 AM Escalation Summary naming Mia",
          "Ben +nothing",
        ].join("\\n +") + "\\n\\n✓",
      ),
    );

    expect(second.status, second.output).toBe(0);
    expect(second.output).not.toMatch(/real-\w+-1/);
    const story = (output: string) => output.slice(output.indexOf("Sandbox:")).replace(/\w{3} \d{1,2} \w{3}/g, "<day>");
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
    ["Ben comes back", 'role: "Admin", left: true }', 'role: "Admin" }', "Ben: got a message at 5:30 PM that isn't in the story.\n| MISSING COMPLIANCE FORM\n|\n| Employee: Leo Placeholder"],
  ])("names the person whose day changed, when %s", async (_what, from, to, message) => {
    const { status, output } = await withChange("sandbox/app/company.ts", from, to);
    expect(status).not.toBe(0);
    expect(output).toContain(message);
  });

  it("exits with an error when the app calls the real Connecteam", async () => {
    const { status, output } = await withChange("sandbox/app/worker.ts", "fetchImpl: connecteam.fetch, ", "");
    expect(status).not.toBe(0);
    expect(output).toContain("api.connecteam.com");
  });
});

it("plays every minute once and in order, from the first clock-in to 7:05 AM", { timeout: 60_000 }, async () => {
  const sandbox = await startSandbox({ configPath: join(root, "sandbox/app/wrangler.jsonc"), settings: SETTINGS, databases: DATABASES });
  try {
    await migrate(sandbox);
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
