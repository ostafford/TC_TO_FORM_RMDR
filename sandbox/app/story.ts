/**
 * Mia's Shift ends at 5:00 PM without the Compliance Form. Her Reminder comes
 * when the Grace Period ends at 5:30 PM. Her Escalation is due at 9:30 PM, but
 * Quiet Hours hold it, so Sam, her direct manager, gets an Escalation Summary
 * at 7:00 AM. The cron runs every minute, as it does live.
 */
import type { SentDm } from "../../test/worker/fake-connecteam.js";
import { timeActivity } from "../../test/worker/webhooks.js";
import { startClock } from "../shared/clock.js";
import type { Sandbox } from "../shared/start.js";
import { MESSAGES_PATH, MIA, SAM, SETTINGS } from "./settings.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Brisbane is always 10 hours ahead of UTC: it has no daylight saving. */
const AHEAD = 10 * HOUR;

const wallClock = new Intl.DateTimeFormat("en-US", { timeZone: SETTINGS.TIME_ZONE, hour: "numeric", minute: "2-digit" });
const show = (at: number) => wallClock.format(at * 1000);

type Person = { userId: number; firstName: string };

/** Plays the story, saying each step. Throws if a message is missing, early, extra or to someone else. */
export async function playMissedForm(sandbox: Sandbox, say: (line: string) => void): Promise<void> {
  // Today, as migration 0016 uses the real time.
  const today = Math.floor((Date.now() / 1000 + AHEAD) / DAY) * DAY - AHEAD;
  const tomorrow = today + DAY;
  const start = today + 9 * HOUR;
  const end = today + 17 * HOUR;
  // Written out, not worked out from the settings: a changed setting must fail the story.
  const graceEnds = end + 30 * MINUTE;
  const escalationDue = today + 21.5 * HOUR;
  const quietHoursEnd = tomorrow + 7 * HOUR;

  // A minute early, so the 9:00 AM cron run is the first.
  const clock = startClock(sandbox, start - MINUTE);
  const tell = (what: string) => say(`${show(clock.now).padStart(8)}  ${what}`);

  /** A webhook from Mia's time clock, arriving now. */
  async function deliver(eventType: "clock_in" | "clock_out") {
    const payload = timeActivity({
      eventType,
      userId: MIA.userId,
      id: "mia-shift-1",
      start,
      ...(eventType === "clock_out" ? { end } : {}),
      timezone: SETTINGS.TIME_ZONE,
    });
    const headers = { "x-webhook-secret": SETTINGS.CT_WEBHOOK_SECRET };
    const { status } = await clock.fetch("/webhook", { method: "POST", headers, body: JSON.stringify(payload) });
    if (status !== 200) throw new Error(`The app answered ${status} to Mia's ${eventType}.`);
  }

  let seen = 0;
  /** Every message sent since the last look, to anyone. */
  async function newMessages(): Promise<SentDm[]> {
    const { dms, posts } = (await (await sandbox.fetch(MESSAGES_PATH)).json()) as { dms: SentDm[]; posts: { text: string }[] };
    if (posts.length) throw new Error(`The app raised a Failure Alert:\n${posts[0]!.text}`);
    const fresh = dms.slice(seen);
    seen = dms.length;
    return fresh;
  }

  /** Go to `time`, with nothing sent to anyone on the way. If something is, the error starts with `expected`. */
  async function nothingUntil(time: number, expected: string, what: string) {
    await clock.goTo(time);
    const sent = await newMessages();
    if (sent.length) throw new Error(`${expected} at ${show(time)}, but ${sent.length} went out. The first went to user ${sent[0]!.userId}:\n${sent[0]!.text}`);
    tell(what);
  }

  /** Go to `time`, where one message goes out: to `person`, with each of `words` in it. */
  async function oneMessageAt(time: number, person: Person, name: string, words: string[]) {
    await clock.goTo(time);
    const [message, ...extra] = await newMessages();
    const at = show(time);
    if (!message) throw new Error(`${person.firstName} should have the ${name} at ${at}, but nothing went out.`);
    if (extra.length) throw new Error(`${person.firstName} should have one message at ${at}, but ${extra.length + 1} went out.`);
    if (message.userId !== person.userId || !words.every((w) => message.text.includes(w))) {
      throw new Error(`The message at ${at} isn't ${person.firstName}'s ${name}. It went to user ${message.userId}:\n${message.text}`);
    }
    tell(`${person.firstName} gets a message, the ${name}:`);
    for (const line of message.text.split("\n")) say(`          | ${line}`.trimEnd());
  }

  await clock.goTo(start);
  await deliver("clock_in");
  tell("Mia clocks in");
  await clock.goTo(end);
  await deliver("clock_out");
  tell("Mia clocks out without the Compliance Form");

  await nothingUntil(graceEnds - MINUTE, "Mia should have no messages", "Mia has no messages");
  await oneMessageAt(graceEnds, MIA, "Reminder", ["We haven't received your form for this shift yet."]);
  await nothingUntil(graceEnds + 5 * MINUTE, "Mia should have no more messages", "Still that one message");

  await nothingUntil(escalationDue, "Sam should have no messages", "Mia's Escalation is due, but Quiet Hours hold it");
  await nothingUntil(quietHoursEnd - MINUTE, "Sam should have no messages", "Sam has no messages");
  await oneMessageAt(quietHoursEnd, SAM, "Escalation Summary", ["MISSING COMPLIANCE FORMS (1)", `${MIA.firstName} ${MIA.lastName}`]);
  await nothingUntil(quietHoursEnd + 5 * MINUTE, "Nobody should have more messages", "Nothing more. Mia still has only her Reminder");
}
