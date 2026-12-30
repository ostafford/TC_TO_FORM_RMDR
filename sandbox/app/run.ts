/** `npm run sandbox`: the whole app on made-up data, with nothing real in reach (#175). */
import { command } from "./command.js";
import { migrate, readMigrations } from "./database.js";
import { playCompany } from "./story.js";

await command(async (sandbox, say) => {
  const migrations = await readMigrations();
  await migrate(sandbox, migrations);
  say(`New database, ${migrations.length} migrations.\n`);
  await playCompany(sandbox, say);
});
