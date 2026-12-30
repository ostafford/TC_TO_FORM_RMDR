/**
 * Mia's Shift ends at 5:00 PM without the Compliance Form, and her Reminder
 * comes when the Grace Period ends at 5:30 PM. The cron runs every minute, as
 * it does live.
 */
import type { SentDm } from "../../test/worker/fake-connecteam.js";
import { timeActivity } from "../../test/worker/webhooks.js";
import type { Sandbox } from "../shared/start.js";
import { ARRIVAL_HEADER, MESSAGES_PATH, MIA, SETTINGS } from "./settings.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Brisbane is always 10 hours ahead of UTC: it has no daylight saving. */
const AHEAD = 10 * HOUR;

const clock = new Intl.DateTimeFormat("en-US", { timeZone: SETTINGS.TIME_ZONE, hour: "numeric", minute: "2-digit" });

/** Plays the story, saying each step. Throws if a message is missing, early, extra or to someone else. */
export async function playMissedForm(sandbox: Sandbox, say: (line: string) => void): Promise<void> {
  // Today, as migration 0016 uses the real time.
  const today = Math.floor((Date.now() / 1000 + AHEAD) / DAY) * DAY - AHEAD;
  const start = today + 9 * HOUR;
  const end = today + 17 * HOUR;
  const graceEnds = end + 30 * MINUTE;

  const tell = (at: number, what: string) => say(`${clock.format(at * 1000).padStart(8)}  ${what}`);

  async function deliver(eventType: "clock_in" | "clock_out", at: number) {
    const payload = timeActivity({
      eventType,
      userId: MIA.userId,
      id: "mia-shift-1",
      start,
      ...(eventType === "clock_out" ? { end } : {}),
      timezone: SETTINGS.TIME_ZONE,
    });
    const headers = { "x-webhook-secret": SETTINGS.CT_WEBHOOK_SECRET, [ARRIVAL_HEADER]: String(at) };
    const { status } = await sandbox.fetch("/webhook", { method: "POST", headers, body: JSON.stringify(payload) });
    if (status !== 200) throw new Error(`The app answered ${status} to Mia's ${eventType}.`);
  }

  async function runCron(from: number, to: number) {
    for (let at = from; at <= to; at += MINUTE) await sandbox.cron("* * * * *", new Date(at * 1000));
  }

  /** Every message so far, to anyone. */
  async function messages(): Promise<SentDm[]> {
    const { dms, posts } = (await (await sandbox.fetch(MESSAGES_PATH)).json()) as { dms: SentDm[]; posts: { text: string }[] };
    if (posts.length) throw new Error(`The app raised a Failure Alert:\n${posts[0]!.text}`);
    return dms;
  }

  await deliver("clock_in", start);
  tell(start, "Mia clocks in");
  await deliver("clock_out", end);
  tell(end, "Mia clocks out without the Compliance Form");

  await runCron(end, graceEnds - MINUTE);
  const early = await messages();
  if (early.length) throw new Error(`Mia should have no messages at 5:29 PM, but ${early.length} went out.`);
  tell(graceEnds - MINUTE, "Mia has no messages");

  await runCron(graceEnds, graceEnds);
  const [reminder, ...extra] = await messages();
  if (!reminder) throw new Error("Mia should have her Reminder at 5:30 PM, but nothing went out.");
  if (extra.length) throw new Error(`Mia should have one message at 5:30 PM, but ${extra.length + 1} went out.`);
  if (reminder.userId !== MIA.userId || !reminder.text.includes("We haven't received your form for this shift yet.")) {
    throw new Error(`The message at 5:30 PM isn't Mia's Reminder. It went to user ${reminder.userId}:\n${reminder.text}`);
  }
  tell(graceEnds, "Mia gets a message, her Reminder:");
  for (const line of reminder.text.split("\n")) say(`          | ${line}`.trimEnd());

  const later = graceEnds + 5 * MINUTE;
  await runCron(graceEnds + MINUTE, later);
  const total = (await messages()).length;
  if (total !== 1) throw new Error(`Mia should still have one message at 5:35 PM, but ${total} have gone out.`);
  tell(later, "Still that one message");
}
