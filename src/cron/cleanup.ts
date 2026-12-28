/**
 * The daily cleanup (#145): deletes finished records older than 90 days, so
 * nothing, employee names included, is kept for ever. What counts as finished
 * and old is in ../store.ts (`cleanUp`).
 *
 * It makes no Connecteam calls and runs last in a cron run, in one small
 * batch. A full batch leaves it due again the next minute, until it has caught
 * up; otherwise it's due a day later. Its next turn is set before it starts,
 * so one that fails is logged and waits for the next day.
 */
import type { CleanupCounts } from "../store.js";
import type { DueStepDeps } from "./dueSteps.js";

/** How long finished records are kept. Fixed for every Deployment, not a setting. */
export const RETENTION_SECONDS = 90 * 24 * 60 * 60;

const CLEANUP_EVERY_SECONDS = 24 * 60 * 60;

/** The most Shifts, and the most of each other record, one run deletes. */
const CLEANUP_BATCH = 100;

/** What this run deleted, or `null` when the cleanup wasn't due or failed. Never throws. */
export async function runCleanup({ store, now, log }: DueStepDeps): Promise<CleanupCounts | null> {
  try {
    const due = await store.state("cleanup_due_at");
    if (due !== null && now < due) return null;
    await store.setState("cleanup_due_at", now + CLEANUP_EVERY_SECONDS);
    const removed = await store.cleanUp(now - RETENTION_SECONDS, CLEANUP_BATCH);
    // A full batch may have left some behind.
    if (Object.values(removed).some((n) => n >= CLEANUP_BATCH)) await store.setState("cleanup_due_at", now);
    return removed;
  } catch (e) {
    (log ?? (() => {}))({ evt: "cleanup_failed", error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
