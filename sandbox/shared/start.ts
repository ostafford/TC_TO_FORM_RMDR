/**
 * Starts a Worker on this machine, behind two locks: only the sandbox's own
 * settings reach it (./settings-lock.ts), and nothing gets out
 * (./outside-lock.ts). Its storage is new each time and gone when it stops, but
 * stays when the app is swapped for another.
 *
 * Nothing in this folder is about one app, so another repo can use it as it is.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions, unstable_readConfig } from "wrangler";
import { OUTSIDE_LOCK, outsideLock } from "./outside-lock.js";
import { strangers, type OwnSettings } from "./settings-lock.js";

export interface SandboxOptions extends OwnSettings {
  /** The sandbox's own Wrangler config. Wrangler reads `.dev.vars` and `.env` from its folder, so keep it away from a real one. */
  configPath: string;
}

export interface Sandbox {
  fetch(path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text(): Promise<string>; json(): Promise<unknown> }>;
  /** Run the app's scheduled handler as if `cron`, one of its cron expressions, fired at `time`. */
  cron(cron: string, time: Date): Promise<void>;
  /**
   * Run another app from here on, behind the same locks, on the same databases
   * and settings. What the old one held in memory is lost, as in a deploy.
   */
  swap(configPath: string): Promise<void>;
  /** The running app's cron expressions. Nothing fires them but `cron`. */
  readonly crons: readonly string[];
  /** One of the app's databases, to set it up. */
  database(binding: string): ReturnType<Miniflare["getD1Database"]>;
  /** Where each blocked call was going, oldest first. */
  readonly blocked: readonly string[];
  /** What the app has logged as an error. */
  readonly errors: readonly string[];
  stop(): Promise<void>;
}

/** Wrangler's own calls to Cloudflare: usage metrics, sample request data and the update check. */
const WRANGLER_KEEPS_QUIET = { WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_HIDE_BANNER: "true" };

export async function startSandbox({ configPath, settings, databases }: SandboxOptions): Promise<Sandbox> {
  Object.assign(process.env, WRANGLER_KEEPS_QUIET);

  const blocked: string[] = [];
  const errors: string[] = [];

  /** What the runtime needs to run one app. Throws if anything but the sandbox's own would reach it. */
  function lockedIn(configPath: string) {
    const { found, buildCommand } = read(configPath);
    const names = strangers(found, { settings, databases });
    // It could write anything into the app's code.
    if (buildCommand) names.push("build.command");
    if (names.length) {
      throw new Error(`These would reach the app and aren't the sandbox's own: ${names.join(", ")}. Look in ${dirname(configPath)} (its config, .dev.vars and .env).`);
    }
    if (!found.main) throw new Error(`${configPath} has no "main".`);

    const { compatibilityDate, compatibilityFlags = [], cronTriggers = [] } = found.workerOptions as {
      compatibilityDate?: string;
      compatibilityFlags?: string[];
      cronTriggers?: string[];
    };
    if (!compatibilityDate) throw new Error(`${configPath} has no "compatibility_date".`);
    const options = convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      handleStructuredLogs: ({ level, message }) => {
        if (level === "error") errors.push(message);
      },
      workers: [
        {
          name: "app",
          modules: [{ type: "ESModule", path: "app.js", contents: build(configPath, found.main) }],
          compatibilityDate,
          compatibilityFlags,
          // The sandbox's own, never what was found.
          bindings: settings,
          d1Databases: databases,
          outboundService: OUTSIDE_LOCK,
        },
        outsideLock(compatibilityDate, (host) => blocked.push(host)),
      ],
    });
    return { options, crons: cronTriggers };
  }

  const first = lockedIn(configPath);
  let crons = first.crons;
  const runtime = new Miniflare(first.options);
  try {
    await runtime.ready;
  } catch (e) {
    await runtime.dispose();
    throw e;
  }

  return {
    fetch: (path, init) => 
      // This call is made from outside the lock, so following a redirect would get out.
      runtime.dispatchFetch(new URL(path, "http://sandbox.example"), { ...init, redirect: "manual" }),
    async cron(cron, time) {
      const worker = await runtime.getWorker();
      const { outcome } = await worker.scheduled({ scheduledTime: time, cron });
      if (outcome !== "ok") throw new Error(`The app's cron failed: ${outcome}`);
    },
    async swap(to) {
      const next = lockedIn(to);
      await runtime.setOptions(next.options);
      crons = next.crons;
    },
    get crons() {
      return crons;
    },
    database: (binding) => runtime.getD1Database(binding),
    blocked,
    errors,
    stop: () => runtime.dispose(),
  };
}

/** How to see what went wrong. The sandbox doesn't print it, as Wrangler can quote a setting's value or a line of code. */
const seeWhy = (configPath: string) => `To see why: npx wrangler deploy --dry-run --config ${configPath}`;

function read(configPath: string) {
  try {
    return {
      found: unstable_getMiniflareWorkerOptions(configPath),
      buildCommand: unstable_readConfig({ config: configPath }).build.command,
    };
  } catch {
    throw new Error(`Wrangler couldn't read ${configPath}. ${seeWhy(configPath)}`);
  }
}

/** The app as one file, built as a deploy builds it, but never deployed. */
function build(configPath: string, main: string): string {
  const out = mkdtempSync(join(tmpdir(), "sandbox-build-"));
  try {
    const wrangler = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin", "wrangler.js");
    const args = [wrangler, "deploy", "--dry-run", "--outdir", out, "--config", configPath];
    // Wrangler writes NODE_ENV into the code, so this machine's own would reach the app.
    const { status } = spawnSync(process.execPath, args, { env: { ...process.env, NODE_ENV: "production" } });
    if (status !== 0) throw new Error(`The app didn't build. ${seeWhy(configPath)}`);
    return readFileSync(join(out, basename(main).replace(/\.\w+$/, ".js")), "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
