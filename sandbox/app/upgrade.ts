/**
 * `npm run sandbox:upgrade`: rehearses a go-live (#181). The live app plays the
 * made-up company's day, the new migrations run on its database at 10:00 PM, and
 * the app in this folder takes over at 10:05 PM.
 */
import { cpSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOut } from "../shared/checkout.js";
import type { Sandbox } from "../shared/start.js";
import { command, CONFIG } from "./command.js";
import { migrate, migrateAndCompare, readMigrations } from "./database.js";
import { LIVE_COMMIT } from "./live.js";
import { CONNECTEAM_PATH } from "./settings.js";
import { playCompany } from "./story.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPO = "https://github.com/ostafford/TC_TO_FORM_RMDR";

/** The live app's code and migrations, with today's sandbox around them. */
function liveApp(into: string) {
  checkOut(LIVE_COMMIT, ["src", "migrations"], [ROOT, REPO], into);
  for (const folder of ["sandbox", "test/worker"]) {
    // Only code and config, so never a `.dev.vars`.
    cpSync(join(ROOT, folder), join(into, folder), { recursive: true, filter: (from) => statSync(from).isDirectory() || /\.(ts|jsonc)$/.test(from) });
  }
  return { configPath: join(into, "sandbox/app/wrangler.jsonc"), migrations: join(into, "migrations") };
}

/**
 * Swap the app. The pretend Connecteam is inside it, so its messages and
 * submissions are carried over: the real one wouldn't forget. Reminder Tasks
 * aren't, as the sandbox has them off.
 */
async function takeOver(sandbox: Sandbox, configPath: string): Promise<void> {
  const held = await (await sandbox.fetch(CONNECTEAM_PATH)).text();
  await sandbox.swap(configPath);
  const { status } = await sandbox.fetch(CONNECTEAM_PATH, { method: "PUT", body: held });
  if (status !== 200) throw new Error(`The new app's pretend Connecteam answered ${status} to what the old one held.`);
}

await command(async (sandbox, say) => {
  const folder = mkdtempSync(join(tmpdir(), "sandbox-live-"));
  try {
    const live = liveApp(folder);
    const ran = await readMigrations(live.migrations);
    const waiting = (await readMigrations()).filter(({ name }) => !ran.some((m) => m.name === name));
    // Today's app started first, so one that can't start is found now and not at 10:05 PM.
    await sandbox.swap(live.configPath);
    await migrate(sandbox, ran);
    say(`The live app is ${LIVE_COMMIT.slice(0, 7)}, with ${ran.length} migrations.\n`);

    await playCompany(sandbox, say, [
      {
        at: "10:00 PM",
        what: waiting.length ? `The new migration${waiting.length > 1 ? "s run" : " runs"}: ${waiting.map((m) => m.name).join(", ")}` : "No new migration is waiting",
        run: () => migrateAndCompare(sandbox, waiting),
      },
      { at: "10:00 PM", what: `The live app carries on, on the ${waiting.length ? "changed" : "same"} database` },
      { at: "10:05 PM", what: "The new app takes over", run: () => takeOver(sandbox, CONFIG) },
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
