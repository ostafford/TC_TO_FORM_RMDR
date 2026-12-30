/**
 * The settings lock: works out everything a Worker would be given, as Wrangler
 * does (its config, `.dev.vars`, `.env`), and refuses anything that isn't the
 * sandbox's own.
 */
import type { Unstable_MiniflareWorkerOptions } from "wrangler";

/** What the sandbox means its app to have. */
export interface OwnSettings {
  /** Each setting's name and made-up value. */
  settings: Record<string, string>;
  /** Each database binding and its made-up id. */
  databases: Record<string, string>;
}

/** Says how to run the app, and gives it nothing. */
const HARMLESS = new Set(["rootPath", "name", "compatibilityDate", "compatibilityFlags", "modulesRules", "cronTriggers"]);

/**
 * The names of whatever would reach the app and isn't the sandbox's own, never
 * their values. An option this doesn't know counts, so a new kind of binding
 * is refused until someone has looked at it.
 */
export function strangers(found: Unstable_MiniflareWorkerOptions, own: OwnSettings): string[] {
  const { bindings, d1Databases, ...others } = found.workerOptions;
  const names = [
    ...namesNotIn(own.settings, bindings, (value) => value),
    ...namesNotIn(own.databases, d1Databases, (db) => (typeof db === "string" ? db : (db as { id?: unknown }).id)),
    ...Object.keys(found.define),
    ...found.externalWorkers.map((w) => w.name ?? "another Worker"),
  ];
  for (const [option, value] of Object.entries(others)) {
    if (HARMLESS.has(option) || isEmpty(value)) continue;
    names.push(...(Array.isArray(value) || typeof value !== "object" ? [option] : Object.keys(value as object)));
  }
  return [...new Set(names)];
}

function namesNotIn(own: Record<string, string>, found: unknown, valueOf: (v: unknown) => unknown): string[] {
  return Object.entries(found ?? {})
    .filter(([name, value]) => !Object.hasOwn(own, name) || valueOf(value) !== own[name])
    .map(([name]) => name);
}

/** Wrangler lists every kind of binding, with nothing in the ones a config doesn't use. */
function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === "object" && Object.values(value).every(isEmpty);
}
