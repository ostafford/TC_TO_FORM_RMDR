/**
 * `npm run dev-vars:restore`, run against a fake wrangler: `.dev.vars` rebuilt
 * from the live Worker, so a cloud session can deploy.
 */
import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDevVars } from "../scripts/lib/deploy-config.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const DB = "11111111-2222-3333-4444-555555555555";
const SETTINGS = {
  COMPLIANCE_FORM_ID: "9001",
  SHIFT_DATE_QUESTION_ID: "",
  WHERE_TO_FIND: "Today's \"Forms\" tab",
  GRACE_PERIOD_MINUTES: "30",
  ESCALATION_DELAY_MINUTES: "240",
  QUIET_HOURS_ENABLED: "true",
  TIME_ZONE: "Australia/Sydney",
  EXCLUDED_ADMIN_IDS: "",
  REMINDER_TASK_ENABLED: "false",
  TASK_BOARD_ID: "",
  CT_PUBLISHER_ID: "4242",
  CT_PUBLISHER_NAME: "Reminders (automated)",
  ALERTS_CHANNEL_ID: "alerts-1",
};

const bindingsOf = (settings: Record<string, string>) => [
  { name: "DB", type: "d1", database_id: DB },
  ...Object.entries(settings).map(([name, text]) => ({ name, type: "plain_text", text })),
  { name: "OLD_SETTING", type: "plain_text", text: "gone" },
  { name: "CT_API_KEY", type: "secret_text" },
  { name: "CT_WEBHOOK_SECRET", type: "secret_text" },
];

/** Run the restore. `bindings` null: no live Worker. `existing`: a `.dev.vars` already there. */
function restore(bindings: unknown[] | null, existing?: string): Promise<{ code: number; out: string; devVars: string }> {
  const dir = mkdtempSync(join(tmpdir(), "restore-dev-vars-"));
  const [bin, devVars, version] = [join(dir, "wrangler"), join(dir, ".dev.vars"), join(dir, "version.json")];
  writeFileSync(version, JSON.stringify({ resources: { bindings } }));
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
case "$1 $2" in
  "deployments status") ${bindings ? `echo '{"versions":[{"version_id":"v1","percentage":100}]}'` : `echo "This Worker does not exist on your account. [code: 10007]" >&2; exit 1`} ;;
  "versions view") cat '${version}' ;;
  *) echo "fake wrangler: unexpected $*" >&2; exit 9 ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  if (existing !== undefined) writeFileSync(devVars, existing);
  return new Promise((resolve) => {
    execFile(
      join(root, "node_modules/.bin/tsx"),
      ["scripts/restore-dev-vars.ts"],
      { cwd: root, env: { ...process.env, WRANGLER_CMD: bin, DEV_VARS_FILE: devVars } },
      (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr, devVars }),
    );
  });
}

describe("npm run dev-vars:restore", { timeout: 30_000 }, () => {
  it("writes the live Worker's database and settings, readable by its owner only, and says the secrets can't be read back", async () => {
    const r = await restore(bindingsOf(SETTINGS));
    expect(r.out).toContain("CT_API_KEY and CT_WEBHOOK_SECRET");
    expect(r.code).toBe(0);
    expect(parseDevVars(readFileSync(r.devVars, "utf8"))).toEqual({ D1_DATABASE_ID: DB, ...SETTINGS });
    expect(statSync(r.devVars).mode & 0o777).toBe(0o600);
  });

  it("never overwrites a .dev.vars that's already there", async () => {
    const r = await restore(bindingsOf(SETTINGS), "CT_API_KEY='the only copy'\n");
    expect(r.code).toBe(1);
    expect(r.out).toContain("already exists");
    expect(readFileSync(r.devVars, "utf8")).toBe("CT_API_KEY='the only copy'\n");
  });

  it("writes nothing when the live Worker is missing a required setting, and names it", async () => {
    const r = await restore(bindingsOf({ ...SETTINGS, TIME_ZONE: "" }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("TIME_ZONE: missing");
    expect(existsSync(r.devVars)).toBe(false);
  });

  it("writes nothing when there's no live Worker to read", async () => {
    const r = await restore(null);
    expect(r.code).toBe(1);
    expect(r.out).toContain("does not exist");
    expect(existsSync(r.devVars)).toBe(false);
  });
});
