/** `npm run sandbox`: the whole app on made-up data, with nothing real in reach (#175). */
import { fileURLToPath } from "node:url";
import { startSandbox, type Sandbox } from "../shared/start.js";
import { migrate } from "./database.js";
import { DATABASES, SETTINGS } from "./settings.js";
import { missedForm } from "./story.js";

const say = (line: string) => console.log(line);

let sandbox: Sandbox | undefined;
try {
  sandbox = await startSandbox({
    configPath: fileURLToPath(new URL("./wrangler.jsonc", import.meta.url)),
    settings: SETTINGS,
    databases: DATABASES,
  });
  say("\nSandbox: made-up data and a pretend Connecteam. Nothing real is in reach.");
  say(`New database, ${await migrate(sandbox)} migrations.\n`);
  await missedForm(sandbox, say);
  if (sandbox.blocked.length) throw new Error("The app tried to call something outside the sandbox.");
  say("\n✓ Mia got exactly one Reminder, when her Grace Period ended.");
} catch (e) {
  process.exitCode = 1;
  console.error(`\n✗ ${(e as Error).message}`);
  if (sandbox?.blocked.length) console.error(`  Blocked calls to: ${[...new Set(sandbox.blocked)].join(", ")}`);
  for (const error of sandbox?.errors ?? []) console.error(`  App error: ${error}`);
} finally {
  await sandbox?.stop();
}
