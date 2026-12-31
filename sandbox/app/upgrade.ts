/**
 * `npm run sandbox:upgrade`: rehearses a go-live (#181). The live app plays the
 * made-up company's day, the new migrations run on its database at 10:00 PM, and
 * the app in this folder takes over at 10:05 PM.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOut } from "../shared/checkout.js";
import type { Sandbox } from "../shared/start.js";
import { COMPANY, type Does } from "./company.js";
import { command, CONFIG } from "./command.js";
import { migrate, migrateAndCompare, readMigrations } from "./database.js";
import { LIVE_COMMIT } from "./live.js";
import { loadLiveStory } from "./live-story.js";
import { CONNECTEAM_PATH } from "./settings.js";
import { playCompany } from "./story.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPO = "https://github.com/ostafford/TC_TO_FORM_RMDR";
const TAKEOVER = "10:05 PM";

/** The live app's code and migrations, with today's sandbox around them, and the live commit's own story. */
async function liveApp(folder: string) {
  const [own, into] = [join(folder, "own"), join(folder, "live")];
  mkdirSync(own);
  // Its story is imported from there, and package.json says that's an ES module.
  checkOut(LIVE_COMMIT, ["src", "migrations", "sandbox", "test/worker", "package.json"], [ROOT, REPO], own);
  for (const code of ["src", "migrations"]) cpSync(join(own, code), join(into, code), { recursive: true });
  for (const code of ["sandbox", "test/worker"]) {
    // Only code and config, so never a `.dev.vars`.
    cpSync(join(ROOT, code), join(into, code), { recursive: true, filter: (from) => statSync(from).isDirectory() || /\.(ts|jsonc)$/.test(from) });
  }
  return { configPath: join(into, "sandbox/app/wrangler.jsonc"), migrations: join(into, "migrations"), story: await loadLiveStory(own, COMPANY) };
}

/**
 * Swap the app. The pretend Connecteam is inside it, so its messages,
 * submissions, Scheduled Shifts and left-out people are carried over: the real one wouldn't forget. Reminder Tasks
 * aren't, as the sandbox has them off.
 */
async function takeOver(sandbox: Sandbox, configPath: string): Promise<void> {
  const held = await (await sandbox.fetch(CONNECTEAM_PATH)).text();
  await sandbox.swap(configPath);
  const { status } = await sandbox.fetch(CONNECTEAM_PATH, { method: "PUT", body: held });
  if (status !== 200) throw new Error(`The new app's pretend Connecteam answered ${status} to what the old one held.`);
}

/**
 * Webhooks after the migrations, as the company's own day ends before them. Each
 * app gets every kind: Priya's Shift is deleted and added back on the live app,
 * and Olive's on the new one. Sam's spans the go-live, with a break on each
 * side. None brings a message. Someone left out of the rehearsal does none of it.
 */
const AROUND_IT: Record<string, Does[]> = {
  Priya: [
    { at: "10:01 PM", does: "clocks in" },
    { at: "10:02 PM", does: "clocks out" },
    { at: "10:03 PM", does: "has the Shift deleted by an Admin" },
    { at: "10:04 PM", does: "has the Shift added back by an Admin" },
    { at: "10:15 PM", does: "sends the Compliance Form" },
  ],
  Sam: [
    { at: "10:02 PM", does: "clocks in" },
    { at: "10:03 PM", does: "starts a break" },
    { at: "10:04 PM", does: "ends the break" },
    { at: "10:07 PM", does: "starts a break" },
    { at: "10:08 PM", does: "ends the break" },
    { at: "10:10 PM", does: "clocks out" },
    { at: "10:15 PM", does: "sends the Compliance Form" },
  ],
  Olive: [
    { at: "10:06 PM", does: "clocks in" },
    { at: "10:10 PM", does: "clocks out" },
    { at: "10:11 PM", does: "has the Shift deleted by an Admin" },
    { at: "10:12 PM", does: "has the Shift added back by an Admin" },
    { at: "10:15 PM", does: "sends the Compliance Form" },
  ],
};

await command(async (sandbox, say) => {
  const folder = mkdtempSync(join(tmpdir(), "sandbox-live-"));
  try {
    const live = await liveApp(folder);
    const ran = await readMigrations(live.migrations);
    const waiting = (await readMigrations()).filter(({ name }) => !ran.some((m) => m.name === name));
    // Today's app started first, so one that can't start is found now and not at 10:05 PM.
    await sandbox.swap(live.configPath);
    await migrate(sandbox, ran);
    say(`The live app is ${LIVE_COMMIT.slice(0, 7)}, with ${ran.length} migrations.\n`);

    await playCompany(sandbox, say, {
      days: AROUND_IT,
      live: { story: live.story, until: TAKEOVER },
      steps: [
        {
          at: "10:00 PM",
          what: waiting.length ? `The new migration${waiting.length > 1 ? "s run" : " runs"}: ${waiting.map((m) => m.name).join(", ")}` : "No new migration is waiting",
          run: () => migrateAndCompare(sandbox, waiting),
        },
        { at: "10:00 PM", what: `The live app carries on, on the ${waiting.length ? "changed" : "same"} database` },
        { at: TAKEOVER, what: "The new app takes over", run: () => takeOver(sandbox, CONFIG) },
      ],
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
