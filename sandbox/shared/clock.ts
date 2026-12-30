/**
 * A clock that moves only when told to, and plays every cron run due
 * on the way, in order. Times are in Unix seconds.
 */
import type { Sandbox } from "./start.js";

/** Tells the app when a request arrives, as it can't read this clock itself. */
export const ARRIVAL_HEADER = "x-sandbox-arrival";

/** The only cron this can play. Any other is refused, as its runs would be missed. */
const EVERY_MINUTE = "* * * * *";
const MINUTE = 60;

export interface Clock {
  readonly now: number;
  /** Move on to `time`, playing each cron run after `now`, up to and including `time`. */
  goTo(time: number): Promise<void>;
  /** Send the app a request that arrives now. */
  fetch: Sandbox["fetch"];
}

export function startClock(sandbox: Sandbox, from: number): Clock {
  const checkCrons = () => {
    if (sandbox.crons.length !== 1 || sandbox.crons[0] !== EVERY_MINUTE) {
      throw new Error(`The clock can only play the cron "${EVERY_MINUTE}", but the config has: ${sandbox.crons.join(", ") || "none"}.`);
    }
  };
  checkCrons();
  let now = from;
  return {
    get now() {
      return now;
    },
    async goTo(time) {
      if (!Number.isFinite(time) || time < now) throw new Error(`The clock can't go back from ${now} to ${time}.`);
      // Again, as the app may have been swapped.
      checkCrons();
      for (let run = (Math.floor(now / MINUTE) + 1) * MINUTE; run <= time; run += MINUTE) {
        now = run;
        await sandbox.cron(EVERY_MINUTE, new Date(run * 1000));
      }
      now = time;
    },
    fetch: (path, init) => sandbox.fetch(path, { ...init, headers: { ...init?.headers, [ARRIVAL_HEADER]: String(now) } }),
  };
}
