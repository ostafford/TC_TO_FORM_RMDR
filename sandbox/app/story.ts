/**
 * Turns the made-up company (./company.ts) into a story the sandbox can play:
 * what each person does becomes a webhook to the app, and what they should
 * get becomes the words to look for. The cron runs every minute, as it does
 * live, from 9:00 AM to 7:05 AM the next day.
 */
import type { FakeSubmission, SentDm } from "../../test/worker/fake-connecteam.js";
import { deletion, formSubmission, manualBreak, timeActivity } from "../../test/worker/webhooks.js";
import { startClock } from "../shared/clock.js";
import { play, type Expected, type Step } from "../shared/play.js";
import type { Sandbox } from "../shared/start.js";
import { allDue, planRehearsal, type OwnStory, type Why } from "./live-story.js";
import { COMPANY, person, type Does, type Gets, type Person } from "./company.js";
import { CONNECTEAM_PATH, SCHEDULER_ID, SETTINGS, SUBMIT_PATH, type Held } from "./settings.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Brisbane is always 10 hours ahead of UTC: it has no daylight saving. */
const AHEAD = 10 * HOUR;

const wallClock = new Intl.DateTimeFormat("en-US", { timeZone: SETTINGS.TIME_ZONE, hour: "numeric", minute: "2-digit" });
const show = (at: number) => wallClock.format(at * 1000);

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "June", "July", "Aug", "Sept", "Oct", "Nov", "Dec"];
/** "Thu 31 Dec" or "Wed 9 June", as every message should write the day. Not the app's own function, so a mistake there shows. */
function dayOf(midnight: number): string {
  const day = new Date((midnight + AHEAD) * 1000);
  return `${DAY_NAMES[day.getUTCDay()]} ${day.getUTCDate()} ${MONTH_NAMES[day.getUTCMonth()]}`;
}

const fullName = (firstName: string) => `${firstName} ${person(firstName).lastName}`;
const scheduledShiftId = (firstName: string) => `sandbox:${firstName}-scheduled-1`;

/** What else happens that day, at times like the company's own. */
export interface Extra {
  steps: (Omit<Step, "at"> & { at: string })[];
  /** More for some of the company to do, by first name. It mustn't change who gets what. */
  days: Record<string, Does[]>;
  /** The live app plays up to and including `until`, and is held to its own story. */
  live?: { story: OwnStory; until: string };
}

/**
 * The message meant, about the right Shift, and nobody else's. It arrives at
 * `at`, and `today` is the midnight the story's first day starts.
 */
export function expected(who: Person, gets: Gets, at: number, today: number): Expected {
  const base = { at, to: who.firstName };
  const shiftLine = (shift: string) => `Shift: ${dayOf(today)}, ${shift}\n`;
  const others = (named: string[]) => COMPANY.map((p) => fullName(p.firstName)).filter((name) => !named.includes(name));
  switch (gets.message) {
    case "Reminder":
      return { ...base, name: "Reminder", words: [`Hi ${who.firstName}`, "We haven't received your form for this shift yet.", shiftLine(gets.shift)] };
    case "still clocked in Reminder":
      return { ...base, name: '"still clocked in" Reminder', words: [`Hi ${who.firstName}`, "You're still clocked in, and we haven't received your form", shiftLine(gets.shift)] };
    case "Escalation": {
      const about = fullName(gets.about);
      return { ...base, name: `Escalation about ${gets.about}`, words: ["MISSING COMPLIANCE FORM\n", `Employee: ${about}\n`, shiftLine(gets.shift)], without: others([about]) };
    }
    case "Escalation Summary": {
      const named = Object.entries(gets.naming);
      return {
        ...base,
        name: `Escalation Summary naming ${named.map(([firstName]) => firstName).join(", ")}`,
        words: [`MISSING COMPLIANCE FORMS (${named.length})`, ...named.map(([firstName, shift]) => `- ${fullName(firstName)} · ${dayOf(today)}, ${shift}\n`)],
        without: others(named.map(([firstName]) => fullName(firstName))),
      };
    }
  }
}

type TimeClockDoes = Exclude<Extract<Does, { does: string }>["does"], `sends the Compliance Form${string}`>;

/**
 * The time clock's webhooks for one person's day, in the order Connecteam sends
 * them (test/worker/manual-breaks.test.ts). Ask in the order things happen: it
 * remembers the Shift Segment they're on.
 */
function webhooksFor({ firstName, userId, scheduled }: Person) {
  const base = { userId, timezone: SETTINGS.TIME_ZONE };
  let segments = 0;
  let breaks = 0;
  let segment: { id: string; start: number; end?: number } | undefined;
  let onBreak: { id: string; start: number } | undefined;

  const latest = () => {
    if (!segment) throw new Error(`${firstName} has no Shift yet.`);
    return segment;
  };
  const tell = (eventType: string) => timeActivity({ ...base, ...latest(), eventType, ...(scheduled ? { schedulerShiftId: scheduledShiftId(firstName) } : {}) });
  const newSegment = (times: { start: number; end?: number }) => (segment = { ...times, id: `${firstName}-shift-${++segments}` });
  const clockIn = (time: number) => {
    newSegment({ start: time });
    return tell("clock_in");
  };
  const clockOut = (time: number) => {
    segment = { ...latest(), end: time };
    return tell("clock_out");
  };

  /** `apart` is how many seconds lie between a break's record and the Shift Segment's. */
  return (does: TimeClockDoes, time: number, apart: number): { eventType: string; eventTimestamp: number }[] => {
    switch (does) {
      case "clocks in":
        return [clockIn(time)];
      case "clocks out":
        return [clockOut(time)];
      case "starts a break":
        onBreak = { id: `${firstName}-break-${++breaks}`, start: time };
        return [clockOut(time - apart), manualBreak({ ...base, ...onBreak, eventType: "clock_in" })];
      case "ends the break": {
        if (!onBreak) throw new Error(`${firstName} isn't on a break.`);
        const ended = manualBreak({ ...base, ...onBreak, end: time - apart, eventType: "clock_out" });
        onBreak = undefined;
        return [ended, clockIn(time)];
      }
      case "has the Shift deleted by an Admin":
        return [deletion({ userId, id: latest().id, at: time })];
      case "has the Shift added back by an Admin": {
        const { start, end } = latest();
        newSegment({ start, ...(end === undefined ? {} : { end }) });
        // Sent when the Admin adds it, not when the Shift ended.
        return [{ ...tell("admin_add"), eventTimestamp: time }];
      }
    }
  };
}

const WHY: Record<Why, (until: string) => string> = {
  new: () => "the live commit's story doesn't have them",
  changed: () => "their day isn't as in the live commit's story",
  moved: (until) => `a message about them moved from one side of ${until} to the other`,
  "added or dropped": () => "a message about them was added or dropped",
};

/** Plays the whole company's day and night, saying each step. Throws if anyone's messages aren't as their entry says. */
export async function playCompany(sandbox: Sandbox, say: (line: string) => void, extra: Extra = { steps: [], days: {} }): Promise<void> {
  for (const { firstName } of COMPANY) person(firstName);
  for (const firstName of Object.keys(extra.days)) person(firstName);
  // Today, as migration 0016 uses the real time.
  const today = Math.floor((Date.now() / 1000 + AHEAD) / DAY) * DAY - AHEAD;
  const at = (time: string) => {
    const [, hour, minute, half, tomorrow] = /^(\d{1,2}):(\d\d) (AM|PM)( tomorrow)?$/.exec(time) ?? [];
    if (!hour) throw new Error(`"${time}" isn't a time like "5:30 PM" or "7:00 AM tomorrow".`);
    return today + (tomorrow ? DAY : 0) + ((Number(hour) % 12) + (half === "PM" ? 12 : 0)) * HOUR + Number(minute) * MINUTE;
  };
  const ownStory: OwnStory = { company: COMPANY, settings: SETTINGS, expected };
  const { live } = extra;
  const { leftOut, due } = live ? planRehearsal(live.story, ownStory, (time) => at(time) <= at(live.until)) : { leftOut: new Map<string, Why>(), due: allDue(ownStory) };
  // The pretend Connecteam in ./worker.ts has these same people, once it's told who is left out.
  const company = COMPANY.filter((p) => !leftOut.has(p.firstName));
  const absent = COMPANY.filter((p) => leftOut.has(p.firstName)).map((p) => p.userId);
  if (live && leftOut.size) {
    say("Left out until the next go-live, so their stories aren't tried against the waiting migrations:");
    for (const [firstName, why] of leftOut) say(`  ${firstName}: ${WHY[why](live.until)}`);
    say("");
  }

  const start = at("9:00 AM");
  // A minute early, so the 9:00 AM cron run is the first.
  const clock = startClock(sandbox, start - MINUTE);

  async function webhook(who: Person, payload: { eventType: string }) {
    const headers = { "x-webhook-secret": SETTINGS.CT_WEBHOOK_SECRET };
    const { status } = await clock.fetch("/webhook", { method: "POST", headers, body: JSON.stringify(payload) });
    if (status !== 200) throw new Error(`${who.firstName}: the app answered ${status} to the ${payload.eventType} webhook.`);
  }

  // One entry each, as `addScheduledShift` keeps them: under V1's key, with an id like V1's.
  const scheduledShifts: Held["scheduledShifts"] = company.flatMap(({ firstName, userId, scheduled }) =>
    scheduled ? [[`1:${SCHEDULER_ID}:${scheduledShiftId(firstName)}`, { id: scheduledShiftId(firstName), startTime: at(scheduled.from), endTime: at(scheduled.to), assignedUserIds: [userId] }]] : [],
  );
  const held: Partial<Held> = { scheduledShifts, leftOut: absent };
  const { status } = await sandbox.fetch(CONNECTEAM_PATH, { method: "PUT", body: JSON.stringify(held) });
  if (status !== 200) throw new Error(`The pretend Connecteam answered ${status} to the Scheduled Shifts and who is left out.`);

  const steps: Step[] = extra.steps.map((step) => ({ ...step, at: at(step.at) }));
  for (const who of company) {
    const { firstName, userId } = who;
    const days = [...(who.day ?? []), ...(extra.days[firstName] ?? [])];
    const toldBy = webhooksFor(who);
    for (const did of days) {
      const time = at(did.at);
      if ("note" in did) {
        steps.push({ at: time, what: did.note });
        continue;
      }
      const what = `${firstName} ${did.does}`;
      if (did.does === "sends the Compliance Form" || did.does === "sends the Compliance Form, but its webhook never arrives") {
        const form: FakeSubmission = {
          formSubmissionId: `${firstName}-form-${time}`,
          formId: Number(SETTINGS.COMPLIANCE_FORM_ID),
          submittingUserId: userId,
          submissionTimestamp: time,
        };
        steps.push({
          at: time,
          what,
          async run() {
            const { status } = await sandbox.fetch(SUBMIT_PATH, { method: "POST", body: JSON.stringify(form) });
            if (status !== 200) throw new Error(`${firstName}: the pretend Connecteam answered ${status} to the Compliance Form.`);
            if (did.does === "sends the Compliance Form") await webhook(who, formSubmission(form));
          },
        });
        continue;
      }
      const payloads = toldBy(did.does, time, "records" in did ? 1 : 0);
      steps.push({
        at: time,
        what,
        async run() {
          for (const payload of payloads) await webhook(who, payload);
        },
      });
    }
  }

  let seen = 0;
  await play(
    {
      people: company.map((p) => p.firstName),
      steps,
      expected: due.map((message) => message.expected(message.who, message.gets, at(message.gets.at), today)),
      until: at("7:05 AM tomorrow"),
    },
    {
      clock,
      show,
      say,
      async newMessages() {
        const { dms, posts } = (await (await sandbox.fetch(CONNECTEAM_PATH)).json()) as { dms: SentDm[]; posts: { text: string }[] };
        if (posts.length) throw new Error(`The app raised a Failure Alert:\n${posts[0]!.text}`);
        const fresh = dms.slice(seen);
        seen = dms.length;
        return fresh.map(({ userId, text }) => ({ to: company.find((p) => p.userId === userId)?.firstName ?? `user ${userId}`, text }));
      },
    },
  );
  // Again, as whoever reads how it ended may not scroll up.
  if (leftOut.size) say(`\nLeft out, so not tried against the waiting migrations: ${[...leftOut.keys()].join(", ")}`);
}
