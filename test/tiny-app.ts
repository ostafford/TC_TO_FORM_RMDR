/** Tiny made-up apps for the tests of `sandbox/shared/`, cleaned up after each test. */
import { afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSandbox, type Sandbox } from "../sandbox/shared/start.js";

export const cleanUps: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanUps.splice(0).reverse()) await f();
});

/** A tiny app in a folder of its own, with `config` on top of the least a config needs. */
export function app(script: string, config: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-tiny-"));
  cleanUps.push(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    "worker.js": script,
    "wrangler.json": JSON.stringify({ name: "tiny-app", main: "worker.js", compatibility_date: "2026-08-15", ...config }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) writeFileSync(join(dir, name), text);
  return join(dir, "wrangler.json");
}

export async function start(configPath: string, settings: Record<string, string> = {}, databases: Record<string, string> = {}): Promise<Sandbox> {
  const sandbox = await startSandbox({ configPath, settings, databases });
  cleanUps.push(() => sandbox.stop());
  return sandbox;
}
