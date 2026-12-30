/**
 * `npm run sandbox` as a person runs it (#175), in a copy of the repo, so a
 * test can plant a `.dev.vars` without touching a real one.
 */
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";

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

describe.concurrent("npm run sandbox", { timeout: 60_000 }, () => {
  it("plays Mia's missed form the same way twice, whatever a real .dev.vars says", async ({ expect }) => {
    const [first, second] = await Promise.all([sandbox(), withFile(".dev.vars", REAL_LOOKING)]);
    expect(first.status, first.output).toBe(0);
    expect(first.output).toMatch(/5:00 PM\s+Mia clocks out/);
    expect(first.output).toMatch(/5:29 PM\s+Mia has no messages/);
    expect(first.output).toMatch(/5:30 PM\s+Mia gets a message/);
    expect(first.output.match(/Hi Mia/g)).toHaveLength(1);
    expect(first.output).toContain("We haven't received your form for this shift yet.");

    expect(second.status, second.output).toBe(0);
    expect(second.output).not.toMatch(/real-\w+-1/);
    const story = (output: string) => output.slice(output.indexOf("Sandbox:")).replace(/\w{3} \d{1,2} \w{3}/g, "<day>");
    expect(story(second.output)).toBe(story(first.output));
  });

  it("stops before the story when a real setting would reach the app, naming it only", async ({ expect }) => {
    const { status, output } = await withFile("sandbox/app/.dev.vars", REAL_LOOKING);
    expect(status).not.toBe(0);
    expect(output).toContain("CT_API_KEY");
    expect(output).not.toMatch(/real-\w+-1/);
    expect(output).not.toContain("Mia");
  });

  it("stops before the story on another database id", async ({ expect }) => {
    const { status, output } = await withChange("sandbox/app/wrangler.jsonc", '"sandbox-only"', '"real-database-1"');
    expect(status).not.toBe(0);
    expect(output).toMatch(/\bDB\b/);
    expect(output).not.toContain("real-database-1");
    expect(output).not.toContain("Mia");
  });

  it.each([
    ["the Reminder comes early", 'GRACE_PERIOD_MINUTES: "30"', 'GRACE_PERIOD_MINUTES: "29"', "no messages at 5:29 PM, but 1 went out"],
    ["the Reminder never comes", 'GRACE_PERIOD_MINUTES: "30"', 'GRACE_PERIOD_MINUTES: "300"', "nothing went out"],
  ])("exits with an error when %s", async (_what, from, to, message) => {
    const { status, output } = await withChange("sandbox/app/settings.ts", from, to);
    expect(status).not.toBe(0);
    expect(output).toContain(message);
  });

  it("exits with an error when the app calls the real Connecteam", async ({ expect }) => {
    const { status, output } = await withChange("sandbox/app/worker.ts", "fetchImpl: connecteam.fetch, ", "");
    expect(status).not.toBe(0);
    expect(output).toContain("api.connecteam.com");
  });
});

it("runs the app on the same runtime version as the real one", () => {
  const [real, own] = ["wrangler.jsonc", "sandbox/app/wrangler.jsonc"].map((c) => unstable_readConfig({ config: join(root, c) }));
  expect(own!.compatibility_date).toBe(real!.compatibility_date);
  expect(own!.compatibility_flags).toEqual(real!.compatibility_flags);
});
