/**
 * Turns the made-up company (./company.ts) into a story the sandbox can play:
 * what each person does becomes a webhook to the app, and what they should
 * get becomes the words to look for. The cron runs every minute, as it does
 * live, from 9:00 AM to 7:05 AM the next day.
 */
import type { FakeSubmission, SentDm } from "../../test/worker/fake-connecteam.js";
import { formSubmission, timeActivity } from "../../test/worker/webhooks.js";
import { startClock } from "../shared/clock.js";
import { play, type Expected, type Step } from "../shared/play.js";
import type { Sandbox } from "../shared/start.js";
import { COMPANY, person, type Does, type Gets, type Person } from "./company.js";
import { CONNECTEAM_PATH, SETTINGS, SUBMIT_PATH } from "./settings.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Brisbane is always 10 hours ahead of UTC: it has no daylight saving. */
const AHEAD = 10 * HOUR;

const wallClock = new Intl.DateTimeFormat("en-US", { timeZone: SETTINGS.TIME_ZONE, hour: "numeric", minute: "2-digit" });
const show = (at: number) => wallClock.format(at * 1000);

/** What else happens that day, at times like the company's own. */
export interface Extra {
  steps: (Omit<Step, "at"> & { at: string })[];
  /** More for some of the company to do, by first name. It mustn't change who gets what. */
  days: Record<string, Does[]>;
}

/** Plays the whole company's day and night, saying each step. Throws if anyone's messages aren't as their entry says. */
export async function playCompany(sandbox: Sandbox, say: (line: string) => void, extra: Extra = { steps: [], days: {} }): Promise<void> {
  // The pretend Connecteam in ./worker.ts has these same people.
  const company = COMPANY;
  for (const { firstName } of company) person(firstName);
  for (const firstName of Object.keys(extra.days)) person(firstName);
  // Today, as migration 0016 uses the real time.
  const today = Math.floor((Date.now() / 1000 + AHEAD) / DAY) * DAY - AHEAD;
  const at = (time: string) => {
    const [, hour, minute, half, tomorrow] = /^(\d{1,2}):(\d\d) (AM|PM)( tomorrow)?$/.exec(time) ?? [];
    if (!hour) throw new Error(`"${time}" isn't a time like "5:30 PM" or "7:00 AM tomorrow".`);
    return today + (tomorrow ? DAY : 0) + ((Number(hour) % 12) + (half === "PM" ? 12 : 0)) * HOUR + Number(minute) * MINUTE;
  };
  const start = at("9:00 AM");
  // A minute early, so the 9:00 AM cron run is the first.
  const clock = startClock(sandbox, start - MINUTE);

  async function webhook(who: Person, payload: { eventType: string }) {
    const headers = { "x-webhook-secret": SETTINGS.CT_WEBHOOK_SECRET };
    const { status } = await clock.fetch("/webhook", { method: "POST", headers, body: JSON.stringify(payload) });
    if (status !== 200) throw new Error(`${who.firstName}: the app answered ${status} to the ${payload.eventType} webhook.`);
  }

  const steps: Step[] = extra.steps.map((step) => ({ ...step, at: at(step.at) }));
  for (const who of company) {
    let clockedIn: number | undefined;
    for (const did of [...(who.day ?? []), ...(extra.days[who.firstName] ?? [])]) {
      const time = at(did.at);
      if ("note" in did) {
        steps.push({ at: time, what: did.note });
        continue;
      }
      if (did.does === "clocks in") clockedIn = time;
      const record = { userId: who.userId, id: `${who.firstName}-shift-1`, start: clockedIn ?? time, timezone: SETTINGS.TIME_ZONE };
      const form: FakeSubmission = {
        formSubmissionId: `${who.firstName}-form-${time}`,
        formId: Number(SETTINGS.COMPLIANCE_FORM_ID),
        submittingUserId: who.userId,
        submissionTimestamp: time,
      };
      steps.push({
        at: time,
        what: `${who.firstName} ${did.does}`,
        async run() {
          if (did.does === "clocks in") await webhook(who, timeActivity({ ...record, eventType: "clock_in" }));
          else if (did.does === "clocks out") await webhook(who, timeActivity({ ...record, eventType: "clock_out", end: time }));
          else {
            const { status } = await sandbox.fetch(SUBMIT_PATH, { method: "POST", body: JSON.stringify(form) });
            if (status !== 200) throw new Error(`${who.firstName}: the pretend Connecteam answered ${status} to the Compliance Form.`);
            if (did.does === "sends the Compliance Form") await webhook(who, formSubmission(form));
          }
        },
      });
    }
  }

  const fullName = (firstName: string) => `${firstName} ${person(firstName).lastName}`;
  const everyone = company.map((p) => fullName(p.firstName));
  const others = (named: string[]) => everyone.filter((name) => !named.includes(name));

  /** The words that make a message the one meant, and nobody else's. */
  function expected(who: Person, gets: Gets): Expected {
    const base = { at: at(gets.at), to: who.firstName };
    if (gets.message === "Reminder") {
      return { ...base, name: "Reminder", words: [`Hi ${who.firstName}`, "We haven't received your form for this shift yet."] };
    }
    if (gets.message === "Escalation") {
      const about = fullName(gets.about);
      return { ...base, name: `Escalation about ${gets.about}`, words: ["MISSING COMPLIANCE FORM\n", `Employee: ${about}\n`], without: others([about]) };
    }
    const named = gets.naming.map(fullName);
    return {
      ...base,
      name: `Escalation Summary naming ${gets.naming.join(", ")}`,
      words: [`MISSING COMPLIANCE FORMS (${named.length})`, ...named.map((n) => `- ${n} · `)],
      without: others(named),
    };
  }

  let seen = 0;
  await play(
    {
      people: company.map((p) => p.firstName),
      steps,
      expected: company.flatMap((who) => (who.gets ?? []).map((gets) => expected(who, gets))),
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
}
