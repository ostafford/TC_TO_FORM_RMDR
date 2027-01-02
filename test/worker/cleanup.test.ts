/**
 * #145: finished records are deleted after 90 days. Once a day the cron
 * removes Shifts that ended over 90 days ago with nothing left to do, and the
 * records around them. What it removed is read from the cron's log line; what
 * that means for people, from the messages that go out.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { FORM_ID, deletion, formSubmission, harness, manualBreak, resetDb, taskCompleted, timeActivity } from "./harness.js";
import type { FakeSubmission } from "./fake-connecteam.js";

// Tue 6 Oct 2026, 9:00 am to 5:02 pm in Sydney (AEDT, UTC+11).
const START = Date.UTC(2026, 9, 5, 22, 0) / 1000;
const END = Date.UTC(2026, 9, 6, 6, 2) / 1000;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GRACE = 30 * MINUTE;
const DELAY = 4 * HOUR;
const REMINDED = END + GRACE;
const ESCALATED = REMINDED + DELAY;
/** The first moment a Shift that ended at END is 90 days old. */
const OLD = END + 90 * DAY;

const JORDAN = { userId: 501, firstName: "Jordan", lastName: "Lee" };
const ADMIN = { userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" };
const TASKS_ON = { REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" };

let h: ReturnType<typeof harness>;
let logs: Record<string, unknown>[];

function setUp(settings: Partial<Record<string, string>> = {}) {
  h = harness(settings);
  h.ct.addForm(FORM_ID, "Daily Safety Checklist").addUser({ ...JORDAN }).addUser({ ...ADMIN });
}

beforeEach(async () => {
  await resetDb();
  setUp();
  logs = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    logs.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NOTHING = { shifts: 0, deliveries: 0, breaks: 0, deletes: 0, finds: 0, undelivered: 0 };

/** Run the cron, and return what its cleanup removed: `null` when none was due. */
async function cleanupAt(at: number) {
  await h.tick(at);
  return logs.filter((l) => l.evt === "cron").at(-1)!.cleanup as typeof NOTHING | null;
}

type Times = { id?: string; userId?: number; start?: number; end?: number };
const event = (eventType: string, over: Times & { schedulerShiftId?: string } = {}) =>
  timeActivity({ eventType, userId: JORDAN.userId, id: "ta-1", start: START, end: END, ...over });
const clockIn = (over: Times = {}) =>
  timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START, ...over });

/** Clock out, then let the Reminder and the Escalation go out. */
async function escalated() {
  await h.webhook(event("clock_out"));
  await h.tick(REMINDED);
  await h.tick(ESCALATED);
  expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId, ADMIN.userId]);
}

const submission = (at: number, id = "s-1"): FakeSubmission => ({
  formSubmissionId: id,
  formId: FORM_ID,
  submittingUserId: JORDAN.userId,
  submissionTimestamp: at,
});

/** Submit the form, and return the Shift it was credited to. */
async function submit(at: number, id?: string) {
  const s = submission(at, id);
  h.ct.submit(s);
  await h.webhook(formSubmission(s), { at });
  return logs.filter((l) => l.eventType === "form_submission").at(-1)!.creditedTo;
}

describe("a finished Shift", () => {
  it("is removed once it ended 90 days ago, and not before", async () => {
    await escalated();
    expect((await cleanupAt(OLD - 1))?.shifts).toBe(0);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(1);
    // Nothing is left for a late submission to count towards.
    expect(await submit(OLD + 2 * DAY)).toBeNull();
  });

  it("submitted while still open is aged by its clock-out", async () => {
    await h.webhook(clockIn());
    expect(await submit(START + HOUR)).toBe("ta-1");
    await h.webhook(event("clock_out"));
    expect((await cleanupAt(OLD - 1))?.shifts).toBe(0);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(1);
  });

  it("entered in advance is aged by when it ended, not when it was entered", async () => {
    await h.webhook(event("admin_add"), { at: START - 60 * DAY });
    await h.tick(REMINDED);
    await h.tick(ESCALATED);
    expect((await cleanupAt(START + 40 * DAY))?.shifts).toBe(0);
    expect((await cleanupAt(OLD))?.shifts).toBe(1);
  });

  it("first known too late to check is removed too", async () => {
    await h.webhook(event("admin_add"), { at: END + 2 * DAY });
    expect((await cleanupAt(OLD))?.shifts).toBe(1);
  });
});

describe("a Shift with something left to do is never removed", () => {
  it("still open: its clock-out still gets the check", async () => {
    await h.webhook(clockIn());
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
    const end = OLD + DAY + HOUR;
    await h.webhook(event("clock_out", { end }));
    await h.tick(end + GRACE);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
  });

  it("submitted, but never clocked out", async () => {
    await h.webhook(clockIn());
    await submit(START + HOUR);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
  });

  it("submitted, but on a break never ended", async () => {
    await h.webhook(clockIn());
    await submit(START + HOUR);
    await h.webhook(event("clock_out", { end: START + 2 * HOUR }));
    await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: START + 2 * HOUR }));
    expect(await cleanupAt(OLD + DAY)).toMatchObject({ shifts: 0, breaks: 0 });

    // Deleted in Connecteam, both go.
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: OLD + DAY }));
    expect(await cleanupAt(OLD + 92 * DAY)).toMatchObject({ shifts: 1, breaks: 1 });
  });

  it("escalated at its Scheduled Shift's end, but still clocked in", async () => {
    h.ct.addScheduler(1).addScheduledShift({ schedulerId: 1, id: "abc", start: START, end: END, userId: JORDAN.userId });
    await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START, schedulerShiftId: "abc" }));
    await h.tick(END);
    await h.tick(REMINDED);
    await h.tick(ESCALATED);
    expect(h.ct.dms).toHaveLength(2);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
  });

  it("in its Grace Period, its check held up all that time", async () => {
    await h.webhook(event("clock_out"));
    h.ct.rejectKey();
    await h.tick(REMINDED);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
  });

  it("awaiting its Escalation, held up all that time", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(REMINDED);
    h.ct.rejectKey();
    await h.tick(ESCALATED);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
  });

  it.each(["left alone", "deleted"])("whose Reminder Task is still open: %s, it goes once the task is closed", async (what) => {
    setUp(TASKS_ON);
    await escalated();
    h.ct.failAll("DELETE", "/tasks/", 503);
    if (what === "deleted") await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: ESCALATED + HOUR }));
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(0);
    expect(h.ct.tasks.size).toBe(1);

    h.ct.recover();
    expect((await cleanupAt(OLD + 2 * DAY))?.shifts).toBe(1);
    expect(h.ct.tasks.size).toBe(0);
  });
});

describe("a deleted Shift", () => {
  it("is removed 90 days after it ended, whatever step it was waiting for", async () => {
    await h.webhook(event("clock_out"));
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: END + MINUTE }));
    expect((await cleanupAt(OLD - 1))?.shifts).toBe(0);
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(1);
  });

  it("isn't read again each minute by the cron's search for due Shifts", async () => {
    for (let i = 0; i < 10; i++) {
      await h.webhook(event("clock_out", { id: `ta-${i}`, userId: 1000 + i }));
      await h.webhook(deletion({ userId: 1000 + i, id: `ta-${i}`, at: END + MINUTE }));
    }
    h.countReads = /^SELECT \* FROM shifts WHERE due_at <=/;
    await h.tick(REMINDED);
    expect(h.rowsRead).toBeLessThan(3);
  });

  it("with no recorded end is removed 90 days after it was deleted", async () => {
    await h.webhook(clockIn());
    const deleted = START + 10 * DAY;
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: deleted }), { at: deleted });
    expect((await cleanupAt(deleted + 90 * DAY - 1))?.shifts).toBe(0);
    expect((await cleanupAt(deleted + 91 * DAY))?.shifts).toBe(1);
  });
});

describe("a submission credited to an old Shift", () => {
  it("still counts for that Shift only, after the Shift turns 90 days old", async () => {
    setUp({ SHIFT_DATE_QUESTION_ID: "q-date" });
    await escalated();
    // Another Shift, 89 days on. During it, the submission for the first one arrives at last.
    const start = OLD - DAY;
    const end = start + 8 * HOUR;
    await h.webhook(clockIn({ id: "ta-2", start }));
    const late = {
      ...submission(start + HOUR),
      answers: [{ questionId: "q-date", questionType: "datetime", timestamp: START, timezone: "Australia/Sydney", isDateSubmitted: true }],
    };
    h.ct.submit(late);
    await h.webhook(formSubmission(late), { at: start + HOUR });
    expect(logs.at(-1)!.creditedTo).toBe("ta-1");

    // The first Shift is 90 days old before the second one is checked.
    await h.webhook(event("clock_out", { id: "ta-2", start, end: end + DAY }));
    expect((await cleanupAt(OLD))?.shifts).toBe(0);
    const before = h.ct.dms.length;
    await h.tick(end + DAY + GRACE);
    expect(h.ct.dms.slice(before).map((d) => d.userId)).toEqual([JORDAN.userId]);

    // It goes 90 days after it was credited.
    expect((await cleanupAt(start + HOUR + 90 * DAY))?.shifts).toBe(1);
  });
});

describe("after a Shift was removed", () => {
  beforeEach(async () => {
    setUp(TASKS_ON);
    await escalated();
  });

  it.each([
    ["an edit", () => event("admin_edit", { end: END + HOUR })],
    ["a repeat of its clock-out", () => event("clock_out")],
    ["a repeat of its clock-in, with no end", () => clockIn()],
    ["a split by a break added later", () => event("admin_add", { id: "ta-1b", start: START + 4 * HOUR })],
    ["a delete", () => deletion({ userId: JORDAN.userId, id: "ta-1", at: OLD })],
  ])("%s sends no message and creates no Reminder Task", async (_, delivery) => {
    const [task] = [...h.ct.tasks.values()];
    await h.tick(END + 7 * DAY); // its Reminder Task's own deletion
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(1);
    const calls = h.ct.calls.length;

    const at = OLD + DAY + HOUR;
    expect((await h.webhook(delivery(), { at })).status).toBe(200);
    expect((await h.webhook(taskCompleted(task!, at), { at })).status).toBe(200);
    for (const t of [MINUTE, GRACE, GRACE + DELAY, 8 * DAY]) await h.tick(at + t);
    expect(h.ct.calls).toHaveLength(calls);

    // Nor does it take the submission for a Shift worked since.
    const start = at + 9 * DAY;
    await h.webhook(clockIn({ id: "ta-2", start }));
    expect(await submit(start + HOUR)).toBe("ta-2");
  });
});

describe("a deleted Shift recreated by a geofence approval", () => {
  it("after its Reminder still gets its Escalation", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(REMINDED);
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: REMINDED + MINUTE }));
    await h.webhook(event("admin_approved_clock_out_outside_geo_fence_request", { id: "ta-2" }), { at: REMINDED + 2 * MINUTE });
    await h.tick(ESCALATED);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId, ADMIN.userId]);
  });
});

describe("Failure Alerts after a cleanup", () => {
  it("a send that failed and recovered long ago doesn't come back, or stop the cron", async () => {
    // Jordan's Reminder is given up on, then a later one gets through.
    await h.webhook(event("clock_out"));
    h.ct.failAll("POST", "/chat/v1/conversations/privateMessage/", 503);
    for (const m of [0, 1, 3, 7, 15, 31, 63]) await h.tick(REMINDED + m * MINUTE);
    h.ct.recover();
    await h.tick(ESCALATED);
    await h.tick(ESCALATED + 1 * MINUTE);
    const posts = h.ct.posts.length;

    // The send that got through is removed with its Shift.
    expect((await cleanupAt(OLD))?.shifts).toBe(1);
    await h.webhook(event("clock_out", { id: "ta-2", start: OLD, end: OLD + 8 * HOUR }));
    await h.tick(OLD + 8 * HOUR + GRACE);
    expect(h.ct.dms.at(-1)!.userId).toBe(JORDAN.userId);
    expect(h.ct.posts).toHaveLength(posts);
  });
});

describe("the records around a Shift", () => {
  const shift = (id: string, start: number, end: number) => ({ timeClockId: 67, userId: JORDAN.userId, kind: "shift" as const, id, start, end, modifiedAt: end });

  it("webhook deliveries, manual breaks, sweep finds and cleared undelivered sends go after 90 days", async () => {
    // One Shift with a break the webhook missed, whose Reminder is given up on, then a send gets through.
    h.ct.addTimeClock(67);
    h.ct.addRecord(shift("ta-1", START, START + 3 * HOUR));
    h.ct.addRecord({ ...shift("br-1", START + 3 * HOUR, START + 4 * HOUR), kind: "manual_break" });
    await h.webhook(event("clock_out", { id: "ta-1b", start: START + 4 * HOUR }));
    await h.tick(END);
    h.ct.failAll("POST", "/chat/v1/conversations/privateMessage/", 503);
    for (const m of [0, 1, 3, 7, 15, 31, 63, 64]) await h.tick(REMINDED + m * MINUTE);
    h.ct.recover();
    await h.tick(ESCALATED);
    await h.tick(ESCALATED + MINUTE);
    // A newer clock-out, so the old delivery isn't the last one.
    await h.webhook(event("clock_out", { id: "ta-9", userId: ADMIN.userId, start: OLD - DAY, end: OLD - DAY + HOUR }));

    expect(await cleanupAt(END + 89 * DAY)).toEqual(NOTHING);
    // The break and both sweep finds, the delivery, the Shift with both segments, the send.
    expect(await cleanupAt(OLD + 2 * DAY)).toEqual({ shifts: 1, deliveries: 1, breaks: 1, deletes: 0, finds: 2, undelivered: 1 });
  });

  it("a remembered delete goes after 90 days, of a record known or never seen (#151)", async () => {
    await h.webhook(clockIn());
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: END }));
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-unknown", at: END }));
    await h.webhook({ ...deletion({ userId: JORDAN.userId, id: "br-1", at: END }), activityType: "manual_break" });
    expect((await cleanupAt(OLD - 1))?.deletes).toBe(0);
    expect((await cleanupAt(OLD + DAY))?.deletes).toBe(3);
  });

  it("a break a Shift is still on stays, so the Shift isn't checked early", async () => {
    await h.webhook(event("clock_out", { end: START + HOUR }));
    await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: START + HOUR }));
    expect((await cleanupAt(OLD + DAY))?.breaks).toBe(0);
    await h.webhook(event("admin_edit", { end: START + HOUR }), { at: OLD + DAY });
    await h.tick(OLD + 2 * DAY);
    expect(h.ct.dms).toEqual([]);
  });

  it.each([
    ["a second after its clock-out", 1, 0],
    ["a second before it", -1, 0],
    ["5 seconds after it", 5, 0],
    ["6 seconds after it, so the Shift isn't on it", 6, 1],
  ])("an open break that starts %s: %i", async (_, gap, removed) => {
    // Submitted, so only its being on the break keeps them both.
    await h.webhook(clockIn());
    await submit(START + HOUR);
    await h.webhook(event("clock_out", { end: START + 2 * HOUR }));
    await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: START + 2 * HOUR + gap }));
    expect(await cleanupAt(OLD + DAY)).toMatchObject({ shifts: removed, breaks: removed });
  });

  it("an open break goes, when only another employee's Shift ends at its start (#227)", async () => {
    await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: START + 2 * HOUR }));
    await h.webhook(event("clock_out", { id: "ta-9", userId: ADMIN.userId, end: START + 2 * HOUR }));
    expect((await cleanupAt(OLD + DAY))?.breaks).toBe(1);
  });

  it("a send no all clear has listed yet stays, and is still listed", async () => {
    await h.webhook(event("clock_out"));
    h.ct.rejectKey();
    await h.tick(REMINDED);
    h.ct.recover();
    h.ct.failAll("POST", "/chat/v1/conversations/channelMessage/", 503).failAll("POST", "/chat/", 503);
    await h.tick(REMINDED + 5 * HOUR); // the block lifts: both sends are skipped
    expect(await cleanupAt(OLD + DAY)).toMatchObject({ shifts: 1, undelivered: 0 });
    h.ct.recover();
    await h.tick(OLD + DAY + MINUTE);
    expect(h.ct.posts.at(-1)!.text).toContain("Jordan Lee");
  });

  it("the last clock-out delivery stays, so lost webhooks are still noticed at once", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(REMINDED);
    await h.tick(ESCALATED);
    expect(await cleanupAt(OLD + DAY)).toMatchObject({ shifts: 1, deliveries: 0 });

    // The next Shift comes only by the sweep.
    const start = OLD + DAY + HOUR;
    h.ct.addTimeClock(67).addRecord(shift("ta-2", start, start + HOUR));
    await h.tick(start + 2 * HOUR);
    await h.tick(start + 2 * HOUR + MINUTE);
    expect(h.ct.posts.map((p) => p.text)).toEqual([expect.stringContaining("CLOCK-OUTS NOT ARRIVING")]);
  });
});

describe("the cleanup itself", () => {
  it("runs once a day", async () => {
    expect(await cleanupAt(END)).toEqual(NOTHING);
    expect(await cleanupAt(END + MINUTE)).toBeNull();
    expect(await cleanupAt(END + DAY - MINUTE)).toBeNull();
    expect(await cleanupAt(END + DAY)).toEqual(NOTHING);
  });

  it("works in batches of 100, one a minute, until it has caught up", async () => {
    // Back-filled too late to check, so each is finished at once.
    for (let i = 0; i < 101; i++) {
      await h.webhook(event("admin_add", { id: `ta-${i}`, userId: 1000 + i }), { at: END + 2 * DAY });
    }
    // The newest clock-out delivery is one of several that came together, so all stay.
    expect(await cleanupAt(OLD)).toEqual({ ...NOTHING, shifts: 100 });
    expect(await cleanupAt(OLD + MINUTE)).toEqual({ ...NOTHING, shifts: 1 });
    expect(await cleanupAt(OLD + 2 * MINUTE)).toBeNull();
  });

  it("run twice at once, removes everything once and harms nothing", async () => {
    await escalated();
    await Promise.all([h.tick(OLD), h.tick(OLD)]);
    const removed = logs.filter((l) => l.evt === "cron").slice(-2).map((l) => (l.cleanup as typeof NOTHING | null)?.shifts ?? 0);
    expect(removed[0]! + removed[1]!).toBe(1);
    expect(logs.filter((l) => l.evt === "cleanup_failed")).toEqual([]);
  });

  it("when it fails, is logged and doesn't stop Reminders; the next day it's tried again", async () => {
    await escalated();
    await h.webhook(event("clock_out", { id: "ta-2", start: OLD - 8 * HOUR, end: OLD - GRACE }));
    h.failSql = /^DELETE FROM shift_segments WHERE shift_id/;
    const dms = h.ct.dms.length;
    expect(await cleanupAt(OLD)).toBeNull();
    expect(h.ct.dms).toHaveLength(dms + 1);
    expect(logs).toContainEqual({ evt: "cleanup_failed", error: expect.stringContaining("test failure") });

    h.failSql = null;
    expect(await cleanupAt(OLD + MINUTE)).toBeNull();
    expect((await cleanupAt(OLD + DAY))?.shifts).toBe(1);
  });
});
