/**
 * `npm run dev-vars:restore`
 *
 * Rebuilds `.dev.vars` from the live Worker (its database id and settings), so
 * a machine without one, such as a cloud session, can deploy. Cloudflare never
 * shows a secret's value, so CT_API_KEY and CT_WEBHOOK_SECRET stay out; a
 * deploy doesn't need them, as it leaves the Worker's own secrets alone.
 *
 * Refuses (exit 1), writing nothing, when `.dev.vars` already exists (it may
 * be the only copy of the secrets), the live Worker can't be read, or it is
 * missing a required setting.
 */
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import {
  SECRET_KEYS,
  checkSettings,
  devVarsFromLive,
  formatDevVars,
  type LiveBinding,
} from "./lib/deploy-config.js";

// The tests point these at a temporary file and a fake wrangler.
const devVarsPath = process.env.DEV_VARS_FILE || ".dev.vars";
const [cmd, ...pre] = process.env.WRANGLER_CMD ? [process.env.WRANGLER_CMD] : ["npx", "--yes", "wrangler"];

function stop(...lines: string[]): never {
  for (const l of lines) console.error(l);
  console.error("Nothing was written.");
  process.exit(1);
}

/** Runs wrangler against the template: only its Worker name is used, and nothing is changed. */
function wranglerJson<T>(args: string[]): T {
  try {
    const out = execFileSync(cmd!, [...pre, ...args, "--json", "--config", "wrangler.jsonc"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out.slice(out.search(/[[{]/))) as T;
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    stop("✗ Couldn't read the live Worker.", `${err.stdout ?? ""}\n${err.stderr ?? String(e)}`.trim());
  }
}

if (existsSync(devVarsPath)) stop(`✗ ${devVarsPath} already exists. Move it away first if you mean to replace it.`);

const status = wranglerJson<{ versions: Array<{ version_id: string; percentage: number }> }>(["deployments", "status"]);
const live = [...status.versions].sort((a, b) => b.percentage - a.percentage)[0];
if (!live) stop("✗ The live Worker has no deployed version.");
const version = wranglerJson<{ resources?: { bindings?: LiveBinding[] } }>(["versions", "view", live.version_id]);

const devVars = devVarsFromLive(version.resources?.bindings ?? []);
const problems = checkSettings(devVars);
if (problems.length > 0) {
  stop("✗ The live Worker has settings that are missing or wrong:", ...problems.map((p) => `    ${p.key}: ${p.problem}`));
}

// "wx": still never an overwrite, if one appeared meanwhile.
writeFileSync(devVarsPath, formatDevVars(devVars), { mode: 0o600, flag: "wx" });
console.log(`✓ ${devVarsPath} rebuilt from the live Worker.`);
console.log(`  Not in it: ${SECRET_KEYS.join(" and ")}, which Cloudflare never shows. A deploy leaves them as they are.`);
