/**
 * Loads a local, git-ignored `.dev.vars` (KEY=VALUE lines) into process.env so
 * the live integration tests can pick up credentials without them ever being
 * passed on a command line or committed. No-op if the file is absent.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDevVars } from "../scripts/lib/deploy-config.js";

try {
  const path = fileURLToPath(new URL("../.dev.vars", import.meta.url));
  // Quotes and all: the setup wizard writes every value in single quotes.
  for (const [key, value] of Object.entries(parseDevVars(readFileSync(path, "utf8")))) {
    if (!(key in process.env)) process.env[key] = value;
  }
} catch {
  // no .dev.vars - fine, integration tests self-skip
}
