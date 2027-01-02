/**
 * #23 (ADR-0001): a worker who takes lunch owes one Compliance Form and gets
 * no Reminder mid-break. Shift Segments joined by a manual break, within 5
 * seconds at both ends (#227), are one Shift. The deliveries follow what Connecteam sent live on
 * 2026-10-21: starting a break sends the segment's ordinary `clock_out`, then
 * the break's `clock_in`; resuming sends the break's `clock_out`, then a new
 * segment's `clock_in`.
 */
import { env } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { FORM_ID, deletion, formSubmission, harness, manualBreak, resetDb, timeActivity } from "./harness.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const GRACE = 30 * MINUTE;

/** Sydney wall-clock time on Tue 6 Oct 2026 (AEDT, UTC+11) as Unix seconds. */
const syd = (hour: number, minute = 0) => Date.UTC(2026, 9, 6, hour - 11, minute) / 1000;

const START = syd(9);
const LUNCH = syd(12);
const BACK = syd(12, 30);
const END = syd(17, 2);

const JORDAN = { userId: 501, firstName: "Jordan", lastName: "Lee" };
const user = JORDAN.userId;

let h: ReturnType<typeof harness>;

beforeEach(async () => {
  await resetDb();
  h = harness();
  h.ct.addUser({ ...JORDAN }).addForm(FORM_ID, "Daily Safety Checklist");
});

const segment = (eventType: string, id: string, start: number, end?: number) =>
  h.webhook(timeActivity({ eventType, userId: user, id, start, ...(end !== undefined ? { end } : {}) }));
const brk = (eventType: string, id: string, start: number, end?: number) =>
  h.webhook(manualBreak({ eventType, userId: user, id, start, ...(end !== undefined ? { end } : {}) }));

/** Clock in at 9, start lunch at `from`: the segment's clock-out, then the break's clock-in. */
async function morningThenBreak(from = LUNCH) {
  await segment("clock_in", "ta-1", START);
  await segment("clock_out", "ta-1", START, from);
  await brk("clock_in", "br-1", from);
}

/** End the break at `at` and resume: the break's clock-out, then a new segment's clock-in. */
async function resume(from: number, at: number) {
  await brk("clock_out", "br-1", from, at);
  await segment("clock_in", "ta-2", at);
}

const checks = () => h.ct.callsTo("GET", `/forms/v1/forms/${FORM_ID}/form-submissions`);

describe("a lunch break", () => {
  it("doesn't end the Shift: no check during or after it, and one check, from the first clock-in, after the last clock-out", async () => {
    await morningThenBreak();
    await h.tick(LUNCH + GRACE);
    await resume(LUNCH, BACK);
    await h.tick(BACK + GRACE);
    expect(h.ct.calls).toEqual([]);

    await segment("clock_out", "ta-2", BACK, END);
    await h.tick(END + GRACE);
    expect(checks().map((c) => [c.query.submittingStartTimestamp, c.query.submittingEndTime])).toEqual([
      [String(START), String(END + GRACE)],
    ]);
    expect(h.ct.dms).toHaveLength(1);
    expect(h.ct.dms[0]?.text).toContain("Shift: Tue 6 Oct, 9:00 am – 5:02 pm");

    await h.tick(END + GRACE + HOUR);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("running past the Grace Period sends no Reminder while it lasts", async () => {
    await morningThenBreak();
    for (const t of [LUNCH + GRACE, LUNCH + HOUR, LUNCH + 3 * HOUR]) await h.tick(t);
    expect(h.ct.calls).toEqual([]);
  });

  it("is one Shift whichever order the deliveries arrive in", async () => {
    await segment("clock_out", "ta-2", BACK, END);
    await brk("clock_out", "br-1", LUNCH, BACK);
    await segment("clock_out", "ta-1", START, LUNCH);
    await h.tick(END + GRACE);
    await h.tick(END + GRACE + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
    expect(checks().map((c) => c.query.submittingStartTimestamp)).toEqual([String(START)]);
  });

  it("is one Shift when the resumed segment arrives before the break has ended", async () => {
    await morningThenBreak();
    await segment("clock_in", "ta-2", BACK);
    await brk("clock_out", "br-1", LUNCH, BACK);
    await segment("clock_out", "ta-2", BACK, END);
    await h.tick(BACK + GRACE);
    expect(h.ct.calls).toEqual([]);
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("counts a submission made during the break", async () => {
    h.ct.submit({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: LUNCH + 10 * MINUTE });
    await morningThenBreak();
    await resume(LUNCH, BACK);
    await segment("clock_out", "ta-2", BACK, END);
    await h.tick(END + GRACE);
    expect(checks()).toHaveLength(1);
    expect(h.ct.dms).toEqual([]);
  });

  it("joins only within seconds at both ends: a resume a minute late starts a new Shift", async () => {
    await morningThenBreak();
    await brk("clock_out", "br-1", LUNCH, BACK);
    await segment("clock_out", "ta-2", BACK + MINUTE, END);

    // The morning ends at the break's end; the afternoon is its own Shift.
    await h.tick(BACK + GRACE);
    expect(h.ct.dms).toHaveLength(1);
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(2);
  });
});

describe("a Shift that ends in a break with no resume", () => {
  it("still gets its check when the part after the break is added too late to have one (#166)", async () => {
    const late = END + 25 * HOUR;
    await morningThenBreak();
    await h.webhook(timeActivity({ eventType: "admin_add", userId: user, id: "ta-2", start: BACK, end: END }), { at: late });
    // Nobody ended the break until now.
    await h.webhook(manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start: LUNCH, end: BACK }), { at: late });
    await h.tick(late + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("ends at the break's end, so the break doesn't use up the Grace Period", async () => {
    const breakEnd = LUNCH + 40 * MINUTE;
    await morningThenBreak();
    await brk("clock_out", "br-1", LUNCH, breakEnd);

    await h.tick(LUNCH + GRACE);
    await h.tick(breakEnd + GRACE - MINUTE);
    expect(h.ct.calls).toEqual([]);
    await h.tick(breakEnd + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(breakEnd + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("works from a break clock-in that already carries its end", async () => {
    const breakEnd = LUNCH + 20 * MINUTE;
    await segment("clock_out", "ta-1", START, LUNCH);
    await brk("clock_in", "br-1", LUNCH, breakEnd);
    await brk("clock_out", "br-1", LUNCH, breakEnd);
    await h.tick(LUNCH + GRACE);
    expect(h.ct.dms).toEqual([]);
    await h.tick(breakEnd + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("ignores a break edit older than one already applied, re-sent after it: the newer end stays (#83)", async () => {
    await morningThenBreak();
    await brk("clock_out", "br-1", LUNCH, LUNCH + 40 * MINUTE);
    // The first edit's delivery got a 5xx, so it was never stored; Connecteam re-sends it after the second.
    const edit = (end: number, at: number) => ({
      ...manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start: LUNCH, end }),
      eventTimestamp: at,
    });
    await h.webhook(edit(LUNCH + 30 * MINUTE, LUNCH + 50 * MINUTE));
    await h.webhook(edit(LUNCH + 20 * MINUTE, LUNCH + 45 * MINUTE), { at: LUNCH + 55 * MINUTE });

    await h.tick(LUNCH + 20 * MINUTE + GRACE);
    expect(h.ct.calls).toEqual([]);
    await h.tick(LUNCH + 30 * MINUTE + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH + 30 * MINUTE + GRACE)]);
  });

  it("left open, with no Scheduled Shift, waits: no Reminder", async () => {
    await morningThenBreak();
    await h.tick(LUNCH + 24 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });

  it("whose break is deleted ends at its last clock-out again", async () => {
    await morningThenBreak();
    // Live: `admin_delete` with `activityType: "manual_break"` and the bare id.
    await h.webhook({ ...deletion({ userId: user, id: "br-1", at: LUNCH + 5 * MINUTE }), activityType: "manual_break" });
    await h.tick(LUNCH + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });
});

describe("a break delivery older than the break's delete, arriving after it (#151)", () => {
  const DELETED = LUNCH + 5 * MINUTE;
  const deleteBreak = () =>
    h.webhook({ ...deletion({ userId: user, id: "br-1", at: DELETED }), activityType: "manual_break" });
  const lateClockIn = () =>
    h.webhook(manualBreak({ eventType: "clock_in", userId: user, id: "br-1", start: LUNCH }), { at: DELETED + MINUTE });

  it.each(["known", "never seen"])("doesn't put the Shift back on a break that was %s", async (what) => {
    await segment("clock_out", "ta-1", START, LUNCH);
    if (what === "known") await brk("admin_add", "br-1", LUNCH);
    await deleteBreak();
    expect((await lateClockIn()).status).toBe(200);
    await h.tick(LUNCH + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("handled at the same moment as the delete, doesn't leave the Shift on the break", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    h.beforeDelete = async () => {
      await brk("clock_in", "br-1", LUNCH);
    };
    await deleteBreak();
    expect(h.beforeDelete).toBeNull();
    await h.tick(LUNCH + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("still counts when it's newer than the delete", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await deleteBreak();
    await h.webhook({ ...manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start: LUNCH }), eventTimestamp: DELETED + MINUTE });
    await h.tick(LUNCH + GRACE);
    expect(h.ct.calls).toEqual([]);
  });
});

describe("a break's delete older than its latest edit, arriving after it (#155)", () => {
  const EDITED = LUNCH + 10 * MINUTE;
  const deleteBreak = (at: number) =>
    h.webhook({ ...deletion({ userId: user, id: "br-1", at }), activityType: "manual_break" }, { at: EDITED + MINUTE });

  beforeEach(async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await h.webhook({ ...manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start: LUNCH }), eventTimestamp: EDITED });
  });

  it("is ignored: the Shift stays on its break", async () => {
    expect((await deleteBreak(EDITED - MINUTE)).status).toBe(200);
    await h.tick(LUNCH + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("still ends the break when it's newer than the edit", async () => {
    await deleteBreak(EDITED + MINUTE);
    await h.tick(LUNCH + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });
});

describe("what isn't a break", () => {
  it("a later manual clock-in after a clock-out starts a new Shift", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await segment("clock_out", "ta-2", BACK, END);
    await h.tick(LUNCH + GRACE);
    expect(h.ct.dms).toHaveLength(1);
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(2);
  });

  it("a break on its own, with no Shift before it, changes nothing", async () => {
    expect((await brk("clock_in", "br-1", LUNCH, BACK)).status).toBe(200);
    await h.tick(BACK + GRACE);
    expect(h.ct.calls).toEqual([]);
  });
});

describe("a break an Admin adds later, splitting a finished record into new ids", () => {
  // Live: an `admin_edit` ends the original at the break's start, then an
  // `admin_add` opens a new id from the break's end. Nothing is sent for the break.
  async function split() {
    await segment("admin_edit", "ta-1", START, LUNCH);
    await segment("admin_add", "ta-2", BACK, END);
  }

  it("after the Reminder maps back to the Shift already checked: no second check", async () => {
    await segment("clock_out", "ta-1", START, END);
    await h.tick(END + GRACE);
    const calls = h.ct.calls.length;

    await split();
    await h.tick(END + GRACE + HOUR);
    await h.tick(END + 2 * GRACE + HOUR);
    expect(h.ct.calls).toHaveLength(calls);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("after a submission was credited maps back too", async () => {
    h.ct.submit({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: END });
    await segment("clock_out", "ta-1", START, END);
    await h.tick(END + GRACE);
    await split();
    await h.tick(END + GRACE + HOUR);
    expect(checks()).toHaveLength(1);
    expect(h.ct.dms).toEqual([]);
  });
});

describe("a Shift with a break, added by an Admin the next day (#169)", () => {
  /** The next day at `hour`, Sydney. */
  const nextDay = (hour: number, minute = 0) => syd(24 + hour, minute);
  const ONE = syd(13);
  const FIVE = syd(17);
  /** Over 24 hours after the morning and the break ended, under 24 after the afternoon did. */
  const ADDED = nextDay(14);

  const deliveries = {
    morning: () => timeActivity({ eventType: "admin_add", userId: user, id: "ta-am", start: START, end: LUNCH }),
    break: () => manualBreak({ eventType: "admin_add", userId: user, id: "br-1", start: LUNCH, end: ONE }),
    afternoon: () => timeActivity({ eventType: "admin_add", userId: user, id: "ta-pm", start: ONE, end: FIVE }),
  };
  type Delivery = keyof typeof deliveries;
  const add = (what: Delivery, at: number) => h.webhook({ ...deliveries[what](), eventTimestamp: at }, { at });

  const submitted = (at: number) =>
    h.ct.submit({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: at });

  const addSegment = (id: string, start: number, end: number, at = ADDED, eventType = "admin_add") =>
    h.webhook({ ...timeActivity({ eventType, userId: user, id, start, end }), eventTimestamp: at }, { at });
  const remove = (id: string, at: number) => h.webhook(deletion({ userId: user, id, at }), { at });
  const remindedOf = () => h.ct.dms.map((d) => d.text.match(/Shift: .*/)?.[0]);
  const WHOLE = ["Shift: Tue 6 Oct, 9:00 am – 5:00 pm"];

  const orders: Delivery[][] = [
    ["break", "morning", "afternoon"],
    ["break", "afternoon", "morning"],
    ["morning", "break", "afternoon"],
    ["morning", "afternoon", "break"],
    ["afternoon", "break", "morning"],
    ["afternoon", "morning", "break"],
  ];

  describe.each(orders)("%s, %s, then %s", (...order) => {
    it("gets one Reminder, for the whole Shift", async () => {
      for (const what of order) await add(what, ADDED);
      await h.tick(ADDED + MINUTE);
      await h.tick(ADDED + HOUR);
      expect(remindedOf()).toEqual(WHOLE);
    });

    it("gets one Reminder with a cron run after each", async () => {
      for (const [i, what] of order.entries()) {
        await add(what, ADDED + 2 * i * MINUTE);
        await h.tick(ADDED + (2 * i + 1) * MINUTE);
      }
      expect(h.ct.dms).toHaveLength(1);
    });

    it.each([
      ["morning", START + HOUR],
      ["afternoon", ONE + HOUR],
    ])("gets none with a form submitted during the %s", async (_, at) => {
      submitted(at);
      for (const what of order) await add(what, ADDED);
      await h.tick(ADDED + MINUTE);
      await h.tick(ADDED + HOUR);
      expect(checks()).toHaveLength(1);
      expect(h.ct.dms).toEqual([]);
    });

    it("gets none when it's all added more than 24 hours after its last part ended", async () => {
      for (const what of order) await add(what, nextDay(17, 1));
      await h.tick(nextDay(17, 2));
      await h.tick(nextDay(19));
      expect(h.ct.calls).toEqual([]);
    });
  });

  it("gets one Reminder when both parts arrive at the same moment", async () => {
    await add("break", ADDED);
    await Promise.all([add("morning", ADDED), add("afternoon", ADDED)]);
    await h.tick(ADDED + MINUTE);
    await h.tick(ADDED + HOUR);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("gets one Reminder when the morning arrives during the afternoon's check", async () => {
    await add("break", ADDED);
    await add("afternoon", ADDED);
    const stall = h.ct.stallNext("GET", "/users/v1/users");
    const check = h.tick(ADDED + MINUTE);
    await stall.reached;
    await add("morning", ADDED + MINUTE);
    stall.release(null);
    await check;
    await h.tick(ADDED + 2 * MINUTE);
    await h.tick(ADDED + 10 * MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("gets no Escalation when the form was submitted during the morning, added after the afternoon's Reminder", async () => {
    h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
    submitted(START + HOUR);
    await add("break", ADDED);
    await add("afternoon", ADDED);
    await h.tick(ADDED + MINUTE);
    await add("morning", ADDED + 2 * MINUTE);
    await h.tick(ADDED + 20 * HOUR);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([user]);
  });

  it("across two breaks gets one Reminder, when only the last part ended less than 24 hours before", async () => {
    await add("morning", ADDED);
    await addSegment("ta-mid", ONE, syd(13, 30));
    await addSegment("ta-last", syd(13, 45), FIVE);
    await h.webhook(manualBreak({ eventType: "admin_add", userId: user, id: "br-2", start: syd(13, 30), end: syd(13, 45) }), { at: ADDED });
    await add("break", ADDED);
    await h.tick(ADDED + MINUTE);
    await h.tick(ADDED + HOUR);
    expect(remindedOf()).toEqual(WHOLE);
  });

  it("counts from when its first part was known, when an edit then ends it earlier", async () => {
    await add("break", ADDED);
    await add("morning", ADDED);
    await add("afternoon", nextDay(16, 30));
    await addSegment("ta-pm", ONE, syd(16), nextDay(16, 31), "admin_edit");
    await h.tick(nextDay(16, 32));
    expect(h.ct.dms).toHaveLength(1);
  });

  it.each([
    ["too late on its own", ADDED],
    ["not too late on its own", nextDay(12, 30)],
  ])("gets one Reminder when the afternoon comes over 24 hours after it ended, to a morning %s", async (_, first) => {
    await add("break", first);
    await add("morning", first);
    await add("afternoon", nextDay(17, 1));
    await h.tick(nextDay(17, 2));
    await h.tick(nextDay(19));
    expect(remindedOf()).toEqual(WHOLE);
  });

  it("gets one Reminder when the morning comes over 24 hours after the Shift ended, the afternoon in time", async () => {
    await add("break", ADDED);
    await add("afternoon", ADDED);
    await add("morning", nextDay(17, 1));
    await h.tick(nextDay(17, 2));
    await h.tick(nextDay(19));
    expect(remindedOf()).toEqual(WHOLE);
  });

  const DAY = 24 * HOUR;

  it.each([
    ["its end is edited later", () => addSegment("ta-am", START, FIVE, ADDED + 30 * DAY, "admin_edit")],
    ["its afternoon is added", () => add("afternoon", ADDED + 30 * DAY)],
  ])("stays unchecked when %s weeks after", async (_, change) => {
    await add("break", ADDED);
    await add("morning", ADDED);
    await change();
    await h.tick(ADDED + 30 * DAY + MINUTE);
    await h.tick(ADDED + 31 * DAY);
    expect(h.ct.calls).toEqual([]);
  });

  it("whose morning was too late doesn't take the next day's form when its break has no end", async () => {
    await add("morning", ADDED);
    await h.webhook({ ...manualBreak({ eventType: "admin_add", userId: user, id: "br-1", start: LUNCH }), eventTimestamp: ADDED }, { at: ADDED });
    await addSegment("ta-next", nextDay(9), nextDay(17), nextDay(17), "clock_out");
    submitted(nextDay(16));
    await h.tick(nextDay(17, 30));
    expect(h.ct.dms).toEqual([]);
  });

  it("still open when a morning too late to check is added is checked once it ends", async () => {
    await segment("clock_in", "ta-pm", ONE);
    await add("break", nextDay(17, 1));
    await add("morning", nextDay(17, 1));
    await addSegment("ta-pm", ONE, FIVE, nextDay(18), "admin_edit");
    await h.tick(nextDay(18, 1));
    expect(remindedOf()).toEqual(WHOLE);
  });

  it.each(["ta-pm", "ta-pm2"])("gets one Reminder when its afternoon is deleted, then restored as %s", async (id) => {
    await add("break", ADDED);
    await add("morning", ADDED);
    await add("afternoon", ADDED);
    await remove("ta-pm", ADDED + MINUTE);
    await addSegment(id, ONE, FIVE, ADDED + 2 * MINUTE);
    await h.tick(ADDED + 3 * MINUTE);
    expect(remindedOf()).toEqual(WHOLE);
  });

  it("gets one Reminder when its morning was first added too long", async () => {
    await addSegment("ta-am", START, syd(13, 30));
    await addSegment("ta-am", START, LUNCH, ADDED + MINUTE, "admin_edit");
    await add("break", ADDED + MINUTE);
    await add("afternoon", ADDED + MINUTE);
    await h.tick(ADDED + 2 * MINUTE);
    expect(remindedOf()).toEqual(WHOLE);
  });

  it.each([
    ["morning", "break"],
    ["break", "morning"],
  ] as const)("ending in a break under 24 hours before gets one Reminder: %s, then %s", async (...order) => {
    for (const what of order) await add(what, nextDay(12, 30));
    await h.tick(nextDay(13, 31));
    expect(h.ct.dms).toHaveLength(1);
  });

  it("takes a submission of a form switched to between its parts", async () => {
    await h.tick(ADDED - MINUTE);
    await add("break", ADDED);
    await add("morning", ADDED);
    h.ct.addForm(9002, "New Checklist");
    h.configure({ COMPLIANCE_FORM_ID: "9002" });
    await h.tick(ADDED + MINUTE);
    h.ct.submit({ formSubmissionId: "s-new", formId: 9002, submittingUserId: user, submissionTimestamp: ONE + HOUR });
    await add("afternoon", ADDED + 2 * MINUTE);
    await h.tick(ADDED + 3 * MINUTE);
    expect(h.ct.dms).toEqual([]);
  });

  it("first known over 90 days after it started stays unchecked, with or without an end", async () => {
    const late = START + 91 * 24 * HOUR;
    await h.webhook({ ...timeActivity({ eventType: "admin_add", userId: user, id: "ta-am", start: START }), eventTimestamp: late }, { at: late });
    await addSegment("ta-am", START, late, late + MINUTE, "admin_edit");
    await h.tick(late + HOUR);
    expect(h.ct.calls).toEqual([]);
  });
});

describe("a segment saved at the same moment as its Shift is joined to another across a break (#173)", () => {
  const NEXT_DAY = 24 * HOUR;
  const EDITED = END + 10 * MINUTE;

  const editAfternoon = () => segment("admin_edit", "ta-2", BACK, EDITED);
  const morning = () => segment("admin_add", "ta-1", START, LUNCH);

  const saves: Record<string, () => Promise<void>> = {
    async "an edit of it"() {
      await segment("clock_out", "ta-2", BACK, END);
      await racing(editAfternoon, morning);
    },
    async "an edit landing during the join"() {
      await segment("clock_out", "ta-2", BACK, END);
      h.beforeFold = async () => {
        await editAfternoon();
      };
      await morning();
      expect(h.beforeFold).toBeNull();
    },
    async "an edit overtaken by its first delivery"() {
      await racing(editAfternoon, async () => {
        await segment("clock_out", "ta-2", BACK, END);
        await morning();
      });
    },
    async "a new record for it"() {
      await segment("clock_out", "ta-2", BACK, END);
      await racing(() => segment("admin_add", "ta-2b", BACK, EDITED), morning);
    },
  };

  /** Deliver `saved`, with `other` landing once the Shift to save it to was looked up. */
  async function racing(saved: () => Promise<Response>, other: () => Promise<unknown>) {
    h.beforeRecord = async () => {
      await other();
    };
    expect((await saved()).status).toBe(200);
    expect(h.beforeRecord).toBeNull();
  }

  beforeEach(async () => {
    await brk("admin_add", "br-1", LUNCH, BACK);
  });

  describe.each(Object.keys(saves))("the afternoon, by %s", (what) => {
    it("gets one Reminder, for the whole Shift with its new end", async () => {
      await saves[what]!();
      await h.tick(END + GRACE);
      expect(h.ct.dms).toEqual([]);
      await h.tick(EDITED + GRACE);
      expect(h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0])).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:12 pm"]);
    });

    it("leaves nothing to take the next day's form", async () => {
      await saves[what]!();
      await h.tick(EDITED + GRACE);
      h.ct.dms.length = 0;

      const at = START + NEXT_DAY;
      await segment("clock_in", "ta-next", at);
      const s = { formSubmissionId: "s-next", formId: FORM_ID, submittingUserId: user, submissionTimestamp: at + HOUR };
      h.ct.submit(s);
      await h.webhook(formSubmission(s));
      await segment("clock_out", "ta-next", at, END + NEXT_DAY);
      await h.tick(END + NEXT_DAY + GRACE);
      expect(h.ct.dms).toEqual([]);
    });
  });
});

describe("a Shift that goes at the same moment as another is joined to it across a break (#189)", () => {
  /** The Shifts reminded about once the Grace Period is over. */
  async function remindedOf() {
    await h.tick(END + GRACE);
    await h.tick(END + GRACE + MINUTE);
    return h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0]);
  }
  const afternoon = () => segment("admin_add", "ta-2", BACK, END);

  beforeEach(async () => {
    await brk("admin_add", "br-1", LUNCH, BACK);
  });

  it("leaves the afternoon its own Reminder when the morning is deleted", async () => {
    await segment("admin_add", "ta-1", START, LUNCH);
    h.beforeFold = async () => {
      await h.webhook(deletion({ userId: user, id: "ta-1", at: END }));
    };
    expect((await afternoon()).status).toBe(200);
    expect(h.beforeFold).toBeNull();
    expect(await remindedOf()).toEqual(["Shift: Tue 6 Oct, 12:30 pm – 5:02 pm"]);
  });

  it("is one Shift when the first and last of its three parts arrive together", async () => {
    const TEA = syd(15);
    const TEA_OVER = syd(15, 15);
    await brk("admin_add", "br-2", TEA, TEA_OVER);
    await segment("admin_add", "ta-2", BACK, TEA);

    // The last part is about to join the middle one. The first part takes the
    // middle one, then waits there until the last part's delivery is done.
    // Its joins before and after that wait are the two inner hooks.
    let first!: Promise<Response>;
    let last!: Promise<Response>;
    h.beforeFold = () =>
      new Promise<void>((middleTaken) => {
        h.beforeFold = async () => {
          h.beforeFold = async () => {
            middleTaken();
            await last.catch(() => {});
          };
        };
        first = segment("admin_add", "ta-1", START, LUNCH);
      });
    last = segment("admin_add", "ta-3", TEA_OVER, END);
    expect((await last).status).toBe(200);
    expect((await first).status).toBe(200);
    expect(h.beforeFold).toBeNull();

    expect(await remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
  });

  it("gets one Reminder when the afternoon joins the morning while its replacement takes its place", async () => {
    await afternoon();
    await segment("admin_add", "ta-2b", BACK - 5 * MINUTE, END);
    h.beforeFold = async () => {
      await segment("admin_add", "ta-1", START, LUNCH);
    };
    expect((await h.webhook(deletion({ userId: user, id: "ta-2", at: END + MINUTE }))).status).toBe(200);
    expect(h.beforeFold).toBeNull();
    expect(await remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
  });

  it("still takes the delete of an afternoon the old version left in a deleted Shift", async () => {
    await afternoon();
    await env.DB.prepare("UPDATE shifts SET deleted_at = ?").bind(END).run();
    await segment("admin_add", "ta-2b", BACK - 5 * MINUTE, END);
    expect((await h.webhook(deletion({ userId: user, id: "ta-2", at: END + MINUTE }))).status).toBe(200);
    expect(await remindedOf()).toEqual(["Shift: Tue 6 Oct, 12:25 pm – 5:02 pm"]);
  });
});

describe("a break handled at the same moment as the clock-out before it (#190)", () => {
  const clockOut = () => segment("clock_out", "ta-1", START, LUNCH);
  const breakStart = () => brk("clock_in", "br-1", LUNCH);

  beforeEach(async () => {
    await segment("clock_in", "ta-1", START);
  });

  it.each([
    { landing: "the clock-out", hook: "beforeBreak", during: breakStart, lands: clockOut },
    { landing: "the break", hook: "beforeRecord", during: clockOut, lands: breakStart },
  ] as const)("sends no Reminder during the break when $landing lands during the other", async ({ hook, during, lands }) => {
    h[hook] = async () => {
      await lands();
    };
    expect((await during()).status).toBe(200);
    expect(h[hook]).toBeNull();
    await h.tick(LUNCH + GRACE);
    expect(h.ct.calls).toEqual([]);

    await resume(LUNCH, BACK);
    await segment("clock_out", "ta-2", BACK, END);
    await h.tick(END + GRACE);
    expect(h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0])).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
  });
});

describe("a change to a Shift at the same moment as it's joined to another across a break (#190)", () => {
  const ONE = syd(13);
  const TWO = syd(14);
  const FIVE = syd(17);
  const TEA_OVER = syd(17, 15);
  const tea = () => brk("admin_add", "br-2", FIVE, TEA_OVER);

  beforeEach(async () => {
    await brk("admin_add", "br-1", ONE, TWO);
    await segment("admin_add", "ta-2", TWO, FIVE);
  });

  /** Deliver `change`, with the morning joining the afternoon once the Shift to change was looked up. */
  async function racing(hook: "beforeBreak" | "beforeSegmentDelete", change: () => Promise<Response>) {
    h[hook] = async () => {
      await segment("admin_add", "ta-1", START, ONE);
    };
    expect((await change()).status).toBe(200);
    expect(h[hook]).toBeNull();
  }

  /** One Reminder, once the Grace Period from `end` is over, for a Shift from 9:00 am to then. */
  async function endsAt(end: number, shown: string) {
    await h.tick(end + GRACE - MINUTE);
    expect(h.ct.dms).toEqual([]);
    await h.tick(end + GRACE);
    await h.tick(TEA_OVER + GRACE);
    expect(h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0])).toEqual([`Shift: Tue 6 Oct, 9:00 am – ${shown}`]);
  }

  it("ends at the end of a break added after it", async () => {
    await racing("beforeBreak", tea);
    await endsAt(TEA_OVER, "5:15 pm");
  });

  it("ends at its last clock-out when the break after it is deleted", async () => {
    await tea();
    await racing("beforeBreak", () => h.webhook({ ...deletion({ userId: user, id: "br-2", at: TEA_OVER }), activityType: "manual_break" }));
    await endsAt(FIVE, "5:00 pm");
  });

  it("ends where the join left it when the afternoon is deleted", async () => {
    await racing("beforeSegmentDelete", () => h.webhook(deletion({ userId: user, id: "ta-2", at: FIVE })));
    await endsAt(TWO, "2:00 pm");
  });
});

describe("a break whose start is moved (#201)", () => {
  const FIVE = syd(17);
  const SIX = syd(18);
  const SIX_15 = syd(18, 15);
  const EDITED = syd(18, 20);

  const editBreak = (start: number, end: number | undefined, at = EDITED, arrives = at) =>
    h.webhook(
      { ...manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start, ...(end !== undefined ? { end } : {}) }), eventTimestamp: at },
      { at: arrives },
    );
  const deleteBreak = (at: number) =>
    h.webhook({ ...deletion({ userId: user, id: "br-1", at }), activityType: "manual_break" });
  const remindedOf = () => h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0]);
  const DAY = "Shift: Tue 6 Oct, 9:00 am – 5:00 pm";

  /** Clock in at 9:00 am and out at 5:00 pm, onto a break. */
  async function dayThenBreak() {
    await segment("clock_in", "ta-1", START);
    await segment("clock_out", "ta-1", START, FIVE);
    await brk("clock_in", "br-1", FIVE);
  }

  it("ends the Shift it came from at its last clock-out, with one Reminder", async () => {
    await dayThenBreak();
    await editBreak(SIX, SIX_15);
    await h.tick(syd(19));
    await h.tick(syd(19, 30));
    expect(remindedOf()).toEqual([DAY]);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(FIVE + GRACE)]);
  });

  it("gives that Shift its whole Grace Period from its last clock-out", async () => {
    await dayThenBreak();
    await editBreak(SIX, SIX_15, FIVE + 5 * MINUTE);
    await h.tick(FIVE + GRACE - MINUTE);
    expect(h.ct.calls).toEqual([]);
    await h.tick(FIVE + GRACE);
    expect(remindedOf()).toEqual([DAY]);
  });

  it("takes back the end of a finished break too", async () => {
    await dayThenBreak();
    await brk("clock_out", "br-1", FIVE, syd(17, 20));
    await editBreak(SIX, SIX_15, syd(17, 25));
    await h.tick(FIVE + GRACE);
    expect(remindedOf()).toEqual([DAY]);
  });

  it("ends a Shift treated as ended at its planned end at its real clock-out", async () => {
    h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "sched-1", start: START, end: syd(17, 30), userId: user });
    await h.webhook(timeActivity({ eventType: "clock_out", userId: user, id: "ta-1", start: START, end: FIVE, schedulerShiftId: "sched-1" }));
    await brk("clock_in", "br-1", FIVE);
    await h.tick(syd(17, 30));
    await editBreak(SIX, SIX_15, syd(17, 40));
    await h.tick(syd(17, 41));
    expect(remindedOf()).toEqual([DAY]);
  });

  describe("from one Shift's end to another's", () => {
    // 9:00 am to 12:00 pm, and 1:00 to 5:00 pm.
    const ONE = syd(13);
    beforeEach(async () => {
      await segment("clock_out", "ta-1", START, LUNCH);
      await segment("clock_out", "ta-2", ONE, FIVE);
    });

    it("leaves both with the right end", async () => {
      await brk("admin_add", "br-1", LUNCH);
      await editBreak(FIVE, syd(17, 15));
      await h.tick(FIVE + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 12:00 pm"]);
      await h.tick(syd(17, 15) + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 12:00 pm", "Shift: Tue 6 Oct, 1:00 pm – 5:15 pm"]);
    });

    it("moved back again, leaves both with the right end", async () => {
      await brk("admin_add", "br-1", LUNCH);
      await editBreak(FIVE, undefined, FIVE + MINUTE);
      await editBreak(LUNCH, undefined, FIVE + 2 * MINUTE);
      await h.tick(FIVE + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 1:00 pm – 5:00 pm"]);
    });

    it("ends both at their last clock-outs when two edits moving it on are handled at the same moment", async () => {
      await brk("admin_add", "br-1", LUNCH);
      h.beforeBreak = async () => {
        await editBreak(FIVE, undefined, FIVE + MINUTE);
      };
      await editBreak(SIX, SIX_15, FIVE + 2 * MINUTE);
      expect(h.beforeBreak).toBeNull();
      await h.tick(FIVE + GRACE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 1:00 pm – 5:00 pm", "Shift: Tue 6 Oct, 9:00 am – 12:00 pm"]);
    });
  });

  describe("by an edit that no longer counts", () => {
    it("older than one already applied, changes neither Shift", async () => {
      await dayThenBreak();
      await segment("clock_out", "ta-2", syd(17, 30), SIX);
      await editBreak(FIVE, undefined, EDITED);
      await editBreak(SIX, undefined, EDITED - MINUTE, EDITED + MINUTE);
      await h.tick(SIX + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 5:30 pm – 6:00 pm"]);
    });

    it("older than the break's delete, changes neither Shift", async () => {
      await dayThenBreak();
      await segment("clock_out", "ta-2", syd(17, 30), SIX);
      await deleteBreak(EDITED);
      await editBreak(SIX, undefined, EDITED - MINUTE, EDITED + MINUTE);
      await h.tick(SIX + GRACE);
      expect(remindedOf()).toEqual([DAY, "Shift: Tue 6 Oct, 5:30 pm – 6:00 pm"]);
    });
  });

  it.each([
    ["the Shift it came from", "older than one already applied", FIVE],
    ["the Shift it would move to", "older than the break's delete", syd(16)],
  ])("doesn't hurry a failing Reminder's next try for %s, by an edit %s", async (_, what, breakAt) => {
    const DMS = `/chat/v1/conversations/privateMessage/${user}`;
    await segment("clock_out", "ta-1", START, FIVE);
    await brk("admin_add", "br-1", breakAt, breakAt + 10 * MINUTE);
    if (what === "older than the break's delete") await deleteBreak(EDITED);
    h.ct.failAll("POST", DMS, 503);
    // Tries, with waits of 1, 2, 4 and 8 minutes after them.
    const first = syd(17, 40);
    for (let m = 0; m <= 7; m++) await h.tick(first + m * MINUTE);
    const tries = h.ct.callsTo("POST", DMS).length;
    expect(tries).toBe(4);

    await editBreak(breakAt === FIVE ? SIX : FIVE, breakAt === FIVE ? SIX_15 : FIVE + 10 * MINUTE, breakAt + MINUTE, first + 8 * MINUTE);
    await h.tick(first + 8 * MINUTE);
    expect(h.ct.callsTo("POST", DMS)).toHaveLength(tries);
    await h.tick(first + 15 * MINUTE);
    expect(h.ct.callsTo("POST", DMS)).toHaveLength(tries + 1);
  });

  it("leaves no Shift open when it's deleted at the same moment as it's moved", async () => {
    await dayThenBreak();
    await segment("clock_out", "ta-2", syd(17, 30), SIX);
    h.beforeBreak = async () => {
      await editBreak(SIX, undefined, EDITED);
    };
    await deleteBreak(EDITED);
    expect(h.beforeBreak).toBeNull();
    await h.tick(SIX + GRACE);
    expect(remindedOf()).toEqual([DAY, "Shift: Tue 6 Oct, 5:30 pm – 6:00 pm"]);
  });

  it("ends the whole Shift when the one it came from is joined to another at the same moment", async () => {
    const ONE = syd(13);
    await brk("admin_add", "br-lunch", LUNCH, ONE);
    await segment("clock_out", "ta-2", ONE, FIVE);
    await brk("clock_in", "br-1", FIVE);
    h.beforeBreak = async () => {
      await segment("admin_add", "ta-1", START, LUNCH);
    };
    await editBreak(SIX, SIX_15);
    expect(h.beforeBreak).toBeNull();
    await h.tick(syd(19));
    await h.tick(syd(19, 30));
    expect(remindedOf()).toEqual([DAY]);
  });

  it.each(["break", "clock-out"])("keeps the Shift on its break when the clock-out before it moves too, the %s first", async (first) => {
    await dayThenBreak();
    const moved = syd(17, 10);
    const edits = [
      () => editBreak(moved, undefined, syd(17, 45)),
      () => h.webhook({ ...timeActivity({ eventType: "admin_edit", userId: user, id: "ta-1", start: START, end: moved }), eventTimestamp: syd(17, 45) }),
    ];
    for (const edit of first === "break" ? edits : edits.reverse()) await edit();
    await h.tick(syd(19));
    expect(h.ct.calls).toEqual([]);
  });

  // Each leaves two Shifts ending where the break started (#211).
  describe.each([
    ["moved", () => editBreak(SIX, SIX_15)],
    ["deleted", () => deleteBreak(EDITED)],
  ])("%s, where a record and its replacement both end", (_, change) => {
    it.each(["old", "new"])("sends one Reminder, for the replacement, with the %s record saved first", async (first) => {
      await brk("clock_in", "br-1", FIVE);
      const records = [
        () => segment("admin_add", "ta-old", START, FIVE),
        () => segment("admin_add", "ta-new", syd(9, 30), FIVE),
      ];
      for (const save of first === "old" ? records : records.reverse()) await save();
      await h.tick(FIVE + GRACE);
      expect(h.ct.calls).toEqual([]);
      await change();
      await h.webhook(deletion({ userId: user, id: "ta-old", at: syd(18, 25) }));
      for (const t of [syd(19), syd(20)]) await h.tick(t);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:30 am – 5:00 pm"]);
    });
  });

  it("doesn't check a Shift again that was checked already", async () => {
    await dayThenBreak();
    await brk("clock_out", "br-1", FIVE, syd(17, 10));
    await h.tick(syd(17, 40));
    await editBreak(SIX, SIX_15);
    await h.tick(syd(19));
    expect(checks()).toHaveLength(1);
    expect(h.ct.dms).toHaveLength(1);
  });
});

describe("a break where a record and its replacement both end, before the old one's delete (#202)", () => {
  const TEN_PAST = syd(9, 10);
  const remindedOf = () => h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0]);
  const deleteOld = (at: number) => h.webhook(deletion({ userId: user, id: "ta-old", at }));

  /** 9:00 am and 9:10 am, both to 12:00 pm, whichever is saved first. */
  async function bothRecords(first = "old") {
    const records = [
      () => segment("clock_out", "ta-old", START, LUNCH),
      () => segment("admin_add", "ta-new", TEN_PAST, LUNCH),
    ];
    for (const save of first === "old" ? records : records.reverse()) await save();
  }

  describe.each(["old", "new"])("the %s record saved first", (first) => {
    beforeEach(() => bothRecords(first));

    it("sends no Reminder during the break", async () => {
      await brk("clock_in", "br-1", LUNCH);
      for (const t of [LUNCH + GRACE, LUNCH + HOUR]) await h.tick(t);
      expect(h.ct.calls).toEqual([]);
    });

    it.each(["during the break", "after resuming", "after the last clock-out"])(
      "sends one Reminder, for the whole Shift, with the old record deleted %s",
      async (when) => {
        await brk("clock_in", "br-1", LUNCH);
        if (when === "during the break") await deleteOld(LUNCH + 10 * MINUTE);
        await h.tick(LUNCH + GRACE);
        await resume(LUNCH, BACK);
        if (when === "after resuming") await deleteOld(BACK + MINUTE);
        await h.tick(BACK + GRACE);
        expect(h.ct.calls).toEqual([]);
        await segment("clock_out", "ta-2", BACK, END);
        if (when === "after the last clock-out") await deleteOld(END + MINUTE);
        await h.tick(END + GRACE);
        await h.tick(END + GRACE + MINUTE);
        expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:10 am – 5:02 pm"]);
      },
    );

    it("ends both at the break's end when nobody resumes", async () => {
      await brk("clock_in", "br-1", LUNCH);
      await brk("clock_out", "br-1", LUNCH, BACK);
      await h.tick(LUNCH + GRACE);
      expect(h.ct.calls).toEqual([]);
      await h.tick(BACK + GRACE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 12:30 pm", "Shift: Tue 6 Oct, 9:10 am – 12:30 pm"]);
    });

    it("ends both at their last clock-out again when the break is deleted", async () => {
      await brk("clock_in", "br-1", LUNCH);
      await h.webhook({ ...deletion({ userId: user, id: "br-1", at: LUNCH + 5 * MINUTE }), activityType: "manual_break" });
      await h.tick(LUNCH + GRACE - MINUTE);
      expect(h.ct.calls).toEqual([]);
      await h.tick(LUNCH + GRACE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 12:00 pm", "Shift: Tue 6 Oct, 9:10 am – 12:00 pm"]);
    });
  });

  describe.each(["old", "new"])("the old record alone linked to a Scheduled Shift, the %s one saved first", (first) => {
    it.each(["never resumed", "resumed and never clocked out of"])("sends the planned end's Reminder for a break %s", async (how) => {
      h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "sched-1", start: START, end: syd(17), userId: user });
      const linked = () =>
        h.webhook(timeActivity({ eventType: "clock_out", userId: user, id: "ta-old", start: START, end: LUNCH, schedulerShiftId: "sched-1" }));
      if (first === "old") await linked();
      await segment("admin_add", "ta-new", TEN_PAST, LUNCH);
      if (first === "new") await linked();
      await brk("clock_in", "br-1", LUNCH);
      await deleteOld(LUNCH + 10 * MINUTE);
      await h.tick(LUNCH + GRACE);
      expect(h.ct.dms).toEqual([]);
      if (how !== "never resumed") await resume(LUNCH, BACK);
      for (const t of [syd(17), syd(17, 30), syd(17, 31)]) await h.tick(t);
      expect(h.ct.dms).toHaveLength(1);
      expect(h.ct.dms[0]?.text).toContain("9:10 am");
    });
  });

  it("keeps a replacement that ended earlier, onto its own break, a Shift of its own", async () => {
    await segment("clock_out", "ta-old", START, LUNCH);
    await segment("admin_add", "ta-new", TEN_PAST, syd(11));
    await brk("clock_in", "br-1", syd(11));
    await deleteOld(LUNCH + 10 * MINUTE);
    await h.tick(LUNCH + GRACE);
    expect(h.ct.calls).toEqual([]);
    await brk("clock_out", "br-1", syd(11), syd(12, 45));
    await h.tick(syd(13, 15));
    expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:10 am – 12:45 pm"]);
  });

  it("leaves another employee's Shift ending at the same moment alone", async () => {
    await bothRecords();
    h.ct.addUser({ userId: 502, firstName: "Sam", lastName: "Park" });
    await h.webhook(timeActivity({ eventType: "clock_out", userId: 502, id: "ta-sam", start: START, end: LUNCH }));
    await brk("clock_in", "br-1", LUNCH);
    await h.tick(LUNCH + GRACE);
    expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 12:00 pm"]);
    expect(h.ct.callsTo("POST", "/chat/v1/conversations/privateMessage/502")).toHaveLength(1);
  });
});

describe("a break recorded a few seconds from the Shift Segments around it (#227)", () => {
  const ONE = syd(13);
  const FIVE = syd(17);
  const DAY = "Shift: Tue 6 Oct, 9:00 am – 5:00 pm";
  const remindedOf = () => h.ct.dms.map((d) => /Shift: .*/.exec(d.text)?.[0]);
  const deleteBreak = (at: number) =>
    h.webhook({ ...deletion({ userId: user, id: "br-1", at }), activityType: "manual_break" });

  // The break is from 12:00 to 1:00 pm. Each example says how long before it the
  // morning ends, and how long after it the afternoon starts. Under 0, they overlap.
  const GAPS: [string, number, number][] = [
    ["a second at both ends", 1, 1],
    ["a second at the start only", 1, 0],
    ["a second at the end only", 0, 1],
    ["5 seconds at both ends", 5, 5],
    ["a second's overlap at both ends", -1, -1],
    ["5 seconds' overlap at both ends", -5, -5],
  ];

  describe.each(GAPS)("%s", (_, before, after) => {
    const morning = () => segment("clock_out", "ta-1", START, LUNCH - before);
    const startBreak = () => brk("clock_in", "br-1", LUNCH);
    const endBreak = () => brk("clock_out", "br-1", LUNCH, ONE);
    const afternoon = () => segment("clock_out", "ta-2", ONE + after, FIVE);

    it("is one Shift: no Reminder during or after the break, and one after the last clock-out", async () => {
      await segment("clock_in", "ta-1", START);
      await morning();
      await startBreak();
      await h.tick(LUNCH + GRACE);
      await endBreak();
      await segment("clock_in", "ta-2", ONE + after);
      await h.tick(ONE + GRACE);
      expect(h.ct.calls).toEqual([]);
      await afternoon();
      await h.tick(FIVE + GRACE);
      await h.tick(syd(18));
      expect(remindedOf()).toEqual([DAY]);
    });

    it.each([
      ["in the morning", syd(10)],
      ["during the break", LUNCH + 10 * MINUTE],
      ["in the afternoon", syd(15)],
    ])("needs one form only, sent %s", async (_when, at) => {
      const send = () =>
        h.webhook(formSubmission({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: at }));
      await segment("clock_in", "ta-1", START);
      if (at < LUNCH) await send();
      await morning();
      await startBreak();
      if (at > LUNCH && at < ONE) await send();
      await endBreak();
      await segment("clock_in", "ta-2", ONE + after);
      if (at > ONE) await send();
      await afternoon();
      await h.tick(FIVE + GRACE);
      expect(h.ct.dms).toEqual([]);
    });

    const parts = { morning, break: endBreak, afternoon };
    type Part = keyof typeof parts;
    it.each<Part[]>([
      ["morning", "break", "afternoon"],
      ["morning", "afternoon", "break"],
      ["break", "morning", "afternoon"],
      ["break", "afternoon", "morning"],
      ["afternoon", "morning", "break"],
      ["afternoon", "break", "morning"],
    ])("is one Shift when they arrive as %s, %s, %s", async (...order) => {
      for (const part of order) await parts[part]();
      await h.tick(FIVE + GRACE);
      await h.tick(syd(18));
      expect(remindedOf()).toEqual([DAY]);
    });

    it("is one Shift when the sweep finds the records", async () => {
      const record = { timeClockId: 67, userId: user };
      h.ct.addTimeClock(67);
      h.ct.addRecord({ ...record, kind: "shift", id: "ta-1", start: START, end: LUNCH - before, modifiedAt: LUNCH });
      h.ct.addRecord({ ...record, kind: "manual_break", id: "br-1", start: LUNCH, end: ONE, modifiedAt: ONE });
      h.ct.addRecord({ ...record, kind: "shift", id: "ta-2", start: ONE + after, end: FIVE, modifiedAt: FIVE });
      await h.tick(FIVE + 10 * MINUTE);
      await h.tick(FIVE + GRACE);
      await h.tick(syd(18));
      expect(remindedOf()).toEqual([DAY]);
    });

    it("waits while the break runs, and ends with it when nobody resumes", async () => {
      await morning();
      await startBreak();
      await h.tick(syd(20));
      expect(h.ct.calls).toEqual([]);
      await brk("clock_out", "br-1", LUNCH, syd(20));
      await h.tick(syd(20) + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 8:00 pm"]);
    });
  });

  it.each([
    ["the start", 6, 0],
    ["the end", 0, 6],
  ])("6 seconds at %s is two Shifts", async (_, before, after) => {
    await segment("clock_out", "ta-1", START, LUNCH - before);
    await brk("clock_out", "br-1", LUNCH, ONE);
    await segment("clock_out", "ta-2", ONE + after, FIVE);
    await h.tick(FIVE + GRACE);
    expect(h.ct.dms).toHaveLength(2);
  });

  it("two Shift Segments a second apart with no break between them stay two Shifts", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await segment("clock_out", "ta-2", LUNCH + 1, FIVE);
    await h.tick(FIVE + GRACE);
    expect(h.ct.dms).toHaveLength(2);
  });

  it("past its planned end, the Reminder says the break is still running", async () => {
    h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "sched-1", start: START, end: FIVE, userId: user });
    await h.webhook(timeActivity({ eventType: "clock_out", userId: user, id: "ta-1", start: START, end: LUNCH - 1, schedulerShiftId: "sched-1" }));
    await brk("clock_in", "br-1", LUNCH);
    for (const t of [LUNCH + MINUTE, FIVE, FIVE + GRACE]) await h.tick(t);
    expect(h.ct.dms.map((d) => d.text)).toEqual([expect.stringContaining("Your break is still running")]);
  });

  it("joins a resume to a Shift already reminded at the break's end: no second Reminder", async () => {
    await segment("clock_out", "ta-1", START, LUNCH - 1);
    await brk("clock_out", "br-1", LUNCH, ONE);
    await h.tick(ONE + GRACE);
    expect(h.ct.dms).toHaveLength(1);
    await segment("clock_out", "ta-2", ONE + 1, FIVE);
    await h.tick(FIVE + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  describe("when the break changes", () => {
    it.each([
      ["moved away", () => brk("admin_edit", "br-1", syd(18), syd(18, 15))],
      ["deleted", () => deleteBreak(LUNCH + 5 * MINUTE)],
    ])("%s, the Shift ends at its last clock-out again", async (_, change) => {
      await segment("clock_out", "ta-1", START, LUNCH - 1);
      await brk("clock_in", "br-1", LUNCH);
      await change();
      await h.tick(LUNCH + GRACE);
      expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH - 1 + GRACE)]);
    });

    it.each([
      ["moved there from later", LUNCH + 20 * MINUTE],
      ["moved there from 6 seconds after the clock-out", LUNCH + 5],
      ["added there by an Admin", null],
    ])("%s, it holds the Reminder", async (_, from) => {
      await segment("clock_out", "ta-1", START, LUNCH - 1);
      const at = LUNCH + 25 * MINUTE;
      if (from !== null) await brk("admin_add", "br-1", from);
      await h.webhook({ ...manualBreak({ eventType: "admin_edit", userId: user, id: "br-1", start: LUNCH }), eventTimestamp: at });
      await h.tick(LUNCH + GRACE);
      expect(h.ct.calls).toEqual([]);
    });
  });

  describe("two breaks with a few seconds of work between them", () => {
    // 12:00:00 to 12:30:00, work from a second later, then a break to 1:00 pm.
    it.each([
      ["3 seconds of work", BACK + 1, BACK + 4, BACK + 5],
      ["as close to the break before as to the one after", BACK, BACK + 2, BACK + 4],
    ])("give one Shift with the right end: %s", async (_, from, to, second) => {
      await segment("clock_out", "ta-1", START, LUNCH - 1);
      await brk("clock_out", "br-1", LUNCH, BACK);
      await segment("clock_out", "ta-2", from, to);
      await brk("clock_in", "br-2", second);
      await h.tick(syd(13) + GRACE);
      expect(h.ct.calls).toEqual([]);
      await brk("clock_out", "br-2", second, ONE);
      await segment("clock_out", "ta-3", ONE + 1, FIVE);
      await h.tick(FIVE + GRACE);
      await h.tick(syd(18));
      expect(remindedOf()).toEqual([DAY]);
    });

    // The first break starts nearer to the work's end than the second does.
    it.each([
      ["the first saved first", ["br-1", "br-2"], 1],
      ["the second saved first", ["br-2", "br-1"], 1],
      ["the work starting a second before the first ends", ["br-1", "br-2"], 2],
    ])("end at the second when the first lasted seconds: %s", async (_, order, lasted) => {
      await segment("clock_out", "ta-1", START, LUNCH);
      await segment("clock_out", "ta-2", LUNCH + 1, LUNCH + 2);
      const breaks: Record<string, () => Promise<Response>> = {
        "br-1": () => brk("clock_out", "br-1", LUNCH, LUNCH + lasted),
        "br-2": () => brk("clock_out", "br-2", LUNCH + 6, ONE),
      };
      for (const id of order) await breaks[id]!();
      await h.tick(LUNCH + HOUR + GRACE - MINUTE);
      expect(h.ct.calls).toEqual([]);
      await h.tick(ONE + GRACE);
      await h.tick(FIVE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 1:00 pm"]);
    });

    it.each([
      ["the closest", LUNCH + 1, LUNCH + 5, LUNCH + 3],
      ["the later of two as close", LUNCH - 2, LUNCH + 2, ONE],
    ])("a clock-out within reach of both is on %s", async (_, first, second, end) => {
      await segment("clock_out", "ta-1", START, LUNCH);
      await brk("admin_add", "br-1", first, LUNCH + 3);
      await brk("admin_add", "br-2", second, ONE);
      await h.tick(end + GRACE);
      expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(end + GRACE)]);
    });
  });

  describe("a wrong break deleted once the right one was added, its start a few seconds later", () => {
    const addRight = async () => {
      await brk("admin_add", "br-1", LUNCH, syd(12, 10));
      await brk("admin_add", "br-2", LUNCH + 2, ONE);
    };

    it("gives one Shift, with one Reminder", async () => {
      await segment("clock_out", "ta-1", START, LUNCH);
      await segment("clock_out", "ta-2", ONE, FIVE);
      await addRight();
      await deleteBreak(FIVE + MINUTE);
      await h.tick(FIVE + GRACE);
      await h.tick(syd(18));
      expect(remindedOf()).toEqual([DAY]);
    });

    it("counts a form sent before the Shift was deleted and added again (#207)", async () => {
      await segment("clock_in", "ta-old", START);
      await h.webhook(formSubmission({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: syd(16) }));
      await h.webhook(deletion({ userId: user, id: "ta-old", at: syd(16, 1) }));
      // Each part is too short to be the whole Shift's replacement on its own.
      await segment("admin_add", "ta-1", syd(9, 50), syd(10, 20));
      await segment("admin_add", "ta-2", syd(10, 35), FIVE);
      await brk("admin_add", "br-1", syd(10, 20), syd(10, 25));
      await brk("admin_add", "br-2", syd(10, 20) + 2, syd(10, 35));
      await deleteBreak(FIVE + MINUTE);
      await h.tick(FIVE + GRACE);
      expect(h.ct.dms).toEqual([]);
    });
  });

  it.each([
    ["the open one saved first", [undefined, ONE]],
    ["the finished one saved first", [ONE, undefined]],
  ])("of two breaks with the same start, the finished one sets the end: %s", async (_, ends) => {
    await segment("clock_out", "ta-1", START, LUNCH - 1);
    for (const [i, end] of ends.entries()) await brk("admin_add", `br-${i}`, LUNCH, end);
    await h.tick(ONE + GRACE);
    expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 1:00 pm"]);
    expect(h.ct.dms[0]?.text).not.toContain("still running");
  });

  // Nobody took a break between the two segments before it, or the two after it.
  it.each([
    ["before", [[START, LUNCH - 3], [LUNCH - 2, LUNCH], [ONE, FIVE]], ["Shift: Tue 6 Oct, 11:59 am – 5:00 pm"]],
    ["after", [[START, LUNCH], [ONE, ONE + 2], [ONE + 4, FIVE]], ["Shift: Tue 6 Oct, 9:00 am – 1:00 pm", "Shift: Tue 6 Oct, 1:00 pm – 5:00 pm"]],
  ])("only the nearest of two segments in a row %s a break joins across it", async (_, segments, shifts) => {
    for (const [i, [start, end]] of segments.entries()) await segment("clock_out", `ta-${i}`, start!, end);
    await brk("clock_out", "br-1", LUNCH, ONE);
    await h.tick(FIVE + GRACE);
    await h.tick(syd(18));
    expect(h.ct.dms).toHaveLength(2);
    expect(remindedOf()).toEqual(expect.arrayContaining(shifts));
  });

  it("a break over before the clock-out isn't one the Shift ran into", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await brk("admin_add", "br-1", LUNCH - 3, LUNCH - 1);
    await h.tick(LUNCH + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(LUNCH + GRACE)]);
  });

  it("a segment seconds long, clocked out of just before the break, isn't taken for the resume", async () => {
    await segment("clock_out", "ta-1", START, LUNCH - 3);
    await segment("clock_out", "ta-2", LUNCH - 2, LUNCH - 1);
    await brk("clock_out", "br-1", LUNCH, LUNCH + 2);
    await h.tick(FIVE);
    expect(h.ct.dms).toHaveLength(2);
  });

  describe("a record and its replacement ending a second apart, on the same break", () => {
    describe.each([
      ["before", LUNCH - 2, LUNCH - 1],
      ["either side of", LUNCH + 1, LUNCH - 1],
    ])("%s its start", (_, oldEnd, newEnd) => {
      it.each(["old", "new"])("are one Shift once the old one is deleted, the %s saved first (#202)", async (first) => {
        h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "sched-1", start: START, end: FIVE, userId: user });
        const records = [
          () => h.webhook(timeActivity({ eventType: "clock_out", userId: user, id: "ta-old", start: START, end: oldEnd, schedulerShiftId: "sched-1" })),
          () => segment("admin_add", "ta-new", syd(9, 10), newEnd),
        ];
        for (const save of first === "old" ? records : records.reverse()) await save();
        await brk("clock_in", "br-1", LUNCH);
        await h.webhook(deletion({ userId: user, id: "ta-old", at: LUNCH + 10 * MINUTE }));
        await h.tick(LUNCH + GRACE);
        expect(h.ct.calls.filter((c) => c.method === "POST")).toEqual([]);
        for (const t of [FIVE, FIVE + GRACE, FIVE + GRACE + MINUTE]) await h.tick(t);
        expect(h.ct.dms.map((d) => d.text)).toEqual([expect.stringContaining("Your break is still running")]);
      });

      it("the new one, reminded on that break, takes the old one's form: no Escalation (#198)", async () => {
        h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
        h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "sched-1", start: START, end: FIVE, userId: user });
        await segment("clock_out", "ta-old", START, oldEnd);
        await brk("clock_in", "br-1", LUNCH);
        const added = { start: syd(9, 10), end: newEnd, schedulerShiftId: "sched-1" };
        await h.webhook(timeActivity({ eventType: "admin_add", userId: user, id: "ta-new", ...added }));
        await h.webhook(formSubmission({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: LUNCH + MINUTE }));
        for (const t of [LUNCH + 2 * MINUTE, FIVE, FIVE + GRACE]) await h.tick(t);
        expect(h.ct.dms.map((d) => d.userId)).toEqual([user]);
        await h.webhook(deletion({ userId: user, id: "ta-old", at: syd(18) }));
        await h.tick(syd(24 + 8));
        expect(h.ct.dms.map((d) => d.userId)).toEqual([user]);
      });
    });
  });

  it("a form sent as the break ended still counts for a resume recorded a second before then, and replaced (#208)", async () => {
    await segment("clock_out", "ta-1", START, LUNCH);
    await brk("clock_out", "br-1", LUNCH, ONE);
    await h.webhook(formSubmission({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: user, submissionTimestamp: LUNCH + 10 * MINUTE }));
    await segment("clock_in", "ta-2", ONE - 1);
    await segment("admin_add", "ta-new", ONE + 5 * MINUTE, FIVE);
    await h.webhook(deletion({ userId: user, id: "ta-2", at: FIVE + MINUTE }));
    await h.tick(FIVE + GRACE);
    expect(h.ct.dms).toEqual([]);
  });
});
