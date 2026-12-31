/**
 * Drives the Worker as a black box: signed webhooks in, `scheduled` at an
 * injected clock, a fake Connecteam out.
 */
import { env, createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { createWorker } from "../../src/index.js";
import { FakeConnecteam } from "./fake-connecteam.js";

export * from "./webhooks.js";

export const SECRET = "test-webhook-secret";
export const FORM_ID = 9001;
export const PUBLISHER_ID = 4242;
export const ALERTS_CHANNEL = "alerts-1";

export async function resetDb(): Promise<void> {
  await env.DB.batch(
    ["send_claims", "reminder_tasks", "shift_segments", "deleted_segments", "shifts", "manual_breaks", "deleted_records", "webhook_deliveries", "sweep_clocks", "worker_state", "sweep_finds", "undelivered", "failure_alerts", "blocks"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
}

export function harness(settings: Partial<Record<string, string>> = {}) {
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "prepare") {
        return (sql: string) => {
          if (h.failSql?.test(sql)) throw new Error("D1_ERROR: test failure");
          const statement = db.prepare(sql);
          if (h.beforeDelete && sql.trimStart().startsWith("INSERT INTO deleted_records")) {
            const hook = h.beforeDelete;
            h.beforeDelete = null;
            return {
              bind: (...values: unknown[]) => ({
                async run() {
                  await hook();
                  return statement.bind(...values).run();
                },
              }),
            };
          }
          if (!h.countReads?.test(sql)) return statement;
          return {
            bind: (...values: unknown[]) => ({
              async all() {
                const r = await statement.bind(...values).all();
                h.rowsRead += r.meta.rows_read;
                return r;
              },
            }),
          };
        };
      }
      if (key !== "batch") {
        const v = Reflect.get(db, key, db);
        return typeof v === "function" ? v.bind(db) : v;
      }
      return async (statements: D1PreparedStatement[]) => {
        const sql = (statements[0] as { statement?: string } | undefined)?.statement ?? "";
        if (h.beforeCredit && sql.trimStart().startsWith("UPDATE shifts SET status = 'submitted'")) {
          const hook = h.beforeCredit;
          h.beforeCredit = null;
          await hook();
        }
        if (h.beforeFold && sql.trimStart().startsWith("UPDATE shift_segments SET shift_id")) {
          const hook = h.beforeFold;
          h.beforeFold = null;
          await hook();
        }
        if (h.beforeRecord && sql.trimStart().startsWith("INSERT INTO shifts")) {
          const hook = h.beforeRecord;
          h.beforeRecord = null;
          await hook();
        }
        const changesBreak = (s: D1PreparedStatement) =>
          /^\s*(INSERT INTO|DELETE FROM) manual_breaks/.test((s as { statement?: string }).statement ?? "");
        if (h.beforeBreak && statements.some(changesBreak)) {
          const hook = h.beforeBreak;
          h.beforeBreak = null;
          await hook();
        }
        const removes = (s: D1PreparedStatement) => /^\s*DELETE FROM shift_segments/.test((s as { statement?: string }).statement ?? "");
        if (h.beforeSegmentDelete && statements.some(removes)) {
          const hook = h.beforeSegmentDelete;
          h.beforeSegmentDelete = null;
          await hook();
        }
        return db.batch(statements);
      };
    },
  });
  // The test Deployment's settings (vitest.config.ts), with any overrides.
  let workerEnv = { ...env, DB, ...settings } as typeof env;
  const ct = new FakeConnecteam({ apiKey: workerEnv.CT_API_KEY });
  let arrival = 0;
  const worker = createWorker({ fetchImpl: ct.fetch, now: () => arrival });

  async function send(method: string, path: string, body: string | null, headers: Record<string, string>) {
    const ctx = createExecutionContext();
    const res = await worker.fetch!(
      new Request(`https://worker.example${path}`, { method, body, headers }) as Request<unknown, IncomingRequestCfProperties>,
      workerEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }

  const h = {
    ct,

    /**
     * Runs once, just before the Worker next credits a submission to a Shift,
     * after it has chosen which: for racing two credits of one submission.
     * Back to `null` once it has run.
     */
    beforeCredit: null as (() => Promise<void>) | null,

    /**
     * Runs once, just before the Worker next remembers a delete: for racing an
     * older delivery with it (#151). Back to `null` once it has run.
     */
    beforeDelete: null as (() => Promise<void>) | null,

    /**
     * Runs once, just before the Worker next folds one Shift into another,
     * after it has chosen which: for racing an edit with it (#167). Back to
     * `null` once it has run.
     */
    beforeFold: null as (() => Promise<void>) | null,

    /**
     * Runs once, just before the Worker next saves a Shift Segment, after it
     * has looked up its Shift: for racing a fold with it (#173). Back to
     * `null` once it has run.
     */
    beforeRecord: null as (() => Promise<void>) | null,

    /**
     * Runs once, just before the Worker next saves or deletes a manual break:
     * for racing a clock-out or a fold with it (#190). Back to `null` once it
     * has run.
     */
    beforeBreak: null as (() => Promise<void>) | null,

    /**
     * Runs once, just before the Worker next deletes a Shift Segment, after it
     * has looked up its Shift: for racing a fold with it (#190). Back to
     * `null` once it has run.
     */
    beforeSegmentDelete: null as (() => Promise<void>) | null,

    /** While set, any D1 statement it matches fails (#145). */
    failSql: null as RegExp | null,

    /** Adds up in `rowsRead` the rows read by each `bind().all()` query it matches (#145). */
    countReads: null as RegExp | null,
    rowsRead: 0,

    /** Change settings from now on, as rerunning a setup step and redeploying does. */
    configure(more: Partial<Record<string, string>>) {
      workerEnv = { ...workerEnv, ...more } as typeof env;
    },

    /**
     * Deliver a webhook. It arrives `at` (Unix seconds); by default a few
     * seconds after the payload's `eventTimestamp`, as a live delivery would.
     */
    async webhook(payload: unknown, opts: { at?: number; headers?: Record<string, string> } = {}) {
      const stamp = (payload as { eventTimestamp?: unknown } | null)?.eventTimestamp;
      arrival = opts.at ?? (typeof stamp === "number" ? stamp + 5 : Math.floor(Date.now() / 1000));
      const body = typeof payload === "string" ? payload : JSON.stringify(payload);
      return send("POST", "/webhook", body, opts.headers ?? { "x-webhook-secret": SECRET });
    },

    /** Any request other than a webhook delivery, signed, with `payload` as its body when given. */
    async request(method: string, path: string, payload?: unknown) {
      return send(method, path, payload === undefined ? null : JSON.stringify(payload), { "x-webhook-secret": SECRET });
    },

    /** Run the cron as if it fired at `atSeconds` (Unix seconds). */
    async tick(atSeconds: number) {
      const ctx = createExecutionContext();
      await worker.scheduled!(createScheduledController({ scheduledTime: atSeconds * 1000, cron: "* * * * *" }), workerEnv, ctx);
      await waitOnExecutionContext(ctx);
    },
  };
  return h;
}
