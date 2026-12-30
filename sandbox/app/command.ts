/** What the sandbox's commands share: starting today's app, and saying how it went. */
import { fileURLToPath } from "node:url";
import { startSandbox, type Sandbox } from "../shared/start.js";
import { DATABASES, SETTINGS } from "./settings.js";

export const CONFIG = fileURLToPath(new URL("./wrangler.jsonc", import.meta.url));

/** Runs `story` on today's app with an empty database. The process exits with an error if anything goes wrong. */
export async function command(story: (sandbox: Sandbox, say: (line: string) => void) => Promise<void>): Promise<void> {
  const say = (line: string) => console.log(line);
  let sandbox: Sandbox | undefined;
  try {
    sandbox = await startSandbox({ configPath: CONFIG, settings: SETTINGS, databases: DATABASES });
    say("\nSandbox: made-up data and a pretend Connecteam. Nothing real is in reach.");
    await story(sandbox, say);
    if (sandbox.blocked.length) throw new Error("The app tried to call something outside the sandbox.");
    say("\n✓ Everything went as the story says.");
  } catch (e) {
    process.exitCode = 1;
    console.error(`\n✗ ${(e as Error).message}`);
    if (sandbox?.blocked.length) console.error(`  Blocked calls to: ${[...new Set(sandbox.blocked)].join(", ")}`);
    for (const error of sandbox?.errors ?? []) console.error(`  App error: ${error}`);
  } finally {
    await sandbox?.stop();
  }
}
