/**
 * #152: an Escalation with nobody to go to is reported to the client. The
 * wizard keeps one Admin ticked, but they can leave later; then the Alerts
 * Channel hears which Missed Forms weren't escalated: once, daily while it
 * lasts, and in an all clear once an Escalation has a recipient again.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ALERTS_CHANNEL, FORM_ID, PUBLISHER_ID, formSubmission, harness, resetDb, timeActivity } from "./harness.js";
import type { FakeUser } from "./fake-connecteam.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Tue 6 Oct 2026, 9:00 am to 5:02 pm in Sydney (AEDT, UTC+11).
const START = Date.UTC(2026, 9, 5, 22, 0) / 1000;
const END = Date.UTC(2026, 9, 6, 6, 2) / 1000;
const REMINDED = END + 30 * MINUTE;
/** 9:32 pm: inside Quiet Hours, for the tests that turn them on. */
const ESCALATE = REMINDED + 4 * HOUR;
/** 7:00 am Wed 7 Oct, when Quiet Hours end. */
const MORNING = Date.UTC(2026, 9, 6, 20, 0) / 1000;

/** How far apart Shifts are, so that one is over with before the next is reminded. */
const LATER = 5 * HOUR;

const JORDAN: FakeUser = { userId: 501, firstName: "Jordan", lastName: "Lee" };
const AVERY: FakeUser = { userId: 502, firstName: "Avery", lastName: "Ng" };
/** The only one of the staff with a direct manager. */
const CASEY: FakeUser = { userId: 503, firstName: "Casey", lastName: "Ory", directManager: 30 };
const ADMIN: FakeUser = { userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" };
const MANAGER: FakeUser = { userId: 30, firstName: "Max", lastName: "Manager" };

let h: ReturnType<typeof harness>;

/** The only Admin is an Excluded Admin, so only Casey's Escalation has anyone to go to. */
function setUp(settings: Partial<Record<string, string>> = {}) {
  h = harness({ EXCLUDED_ADMIN_IDS: String(ADMIN.userId), ...settings });
  h.ct.addForm(FORM_ID, "Daily Safety Checklist");
  for (const u of [JORDAN, AVERY, CASEY, ADMIN, MANAGER]) h.ct.addUser({ ...u });
}

beforeEach(async () => {
  await resetDb();
  setUp();
});

/** The user works the Shift, `later` seconds after START to END, and is reminded. */
async function reminded(user: FakeUser, later = 0) {
  await h.webhook(
    timeActivity({ eventType: "clock_out", userId: user.userId, id: `ta-${user.userId}-${later}`, start: START + later, end: END + later }),
  );
  await h.tick(REMINDED + later);
}

/** The user misses the form, and the escalation point passes. */
async function missed(user: FakeUser, later = 0) {
  await reminded(user, later);
  await h.tick(ESCALATE + later);
}

const posts = () => h.ct.posts.map((p) => p.text);
const escalatedTo = () => h.ct.dms.map((d) => d.userId).filter((id) => id < 500);

const alertFor = (who: string) =>
  "ALERT · NO ONE TO ESCALATE TO\n\n" +
  "Cause: no active Admin or direct manager receives escalations\n" +
  `Not escalated: ${who}\n\n` +
  'Action: rerun setup step "Who receives escalations".';

describe("an Escalation with no recipients", () => {
  it("is reported to the Alerts Channel, naming who it was about, and not to the Excluded Admin", async () => {
    await missed(JORDAN);
    await h.tick(ESCALATE + MINUTE);
    expect(h.ct.posts).toEqual([
      { conversationId: ALERTS_CHANNEL, senderId: PUBLISHER_ID, text: alertFor("1 missed form (Jordan Lee)") },
    ]);
    expect(escalatedTo()).toEqual([]);
  });

  it("finishes the Shift: an Admin ticked again later isn't sent it", async () => {
    await missed(JORDAN);
    h.configure({ EXCLUDED_ADMIN_IDS: "" });
    for (let m = 1; m <= 70; m++) await h.tick(ESCALATE + m * MINUTE);
    expect(escalatedTo()).toEqual([]);
  });

  it("is reported again each day it lasts, listing everyone so far", async () => {
    await missed(JORDAN);
    await h.tick(ESCALATE + MINUTE);
    await missed(AVERY, LATER);
    await h.tick(ESCALATE + DAY);
    expect(posts()).toHaveLength(1);
    await h.tick(ESCALATE + DAY + MINUTE);
    await h.tick(ESCALATE + DAY + 2 * MINUTE);
    expect(posts()).toEqual([alertFor("1 missed form (Jordan Lee)"), alertFor("2 missed forms (Jordan Lee, Avery Ng)")]);
  });

  it("is still reported when another Escalation in the same run has a recipient, who gets theirs", async () => {
    await reminded(JORDAN);
    await reminded(CASEY);
    await h.tick(ESCALATE);
    await h.tick(ESCALATE + MINUTE);
    expect(escalatedTo()).toEqual([MANAGER.userId]);
    expect(posts()).toEqual([alertFor("1 missed form (Jordan Lee)")]);
  });

  it("in the Escalation Summary is reported the same way once Quiet Hours end; those with a recipient still go out", async () => {
    setUp({ QUIET_HOURS_ENABLED: "true" });
    await reminded(JORDAN);
    await reminded(AVERY);
    await reminded(CASEY);
    await h.tick(ESCALATE);
    await h.tick(MORNING - MINUTE);
    expect(posts()).toEqual([]);
    await h.tick(MORNING);
    await h.tick(MORNING + MINUTE);
    expect(escalatedTo()).toEqual([MANAGER.userId]);
    expect(posts()).toEqual([alertFor("2 missed forms (Jordan Lee, Avery Ng)")]);
  });

  it("raises nothing when the form was submitted before the escalation point", async () => {
    await reminded(JORDAN);
    const late = { formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: REMINDED + HOUR };
    h.ct.submit(late);
    await h.webhook(formSubmission(late));
    await h.tick(ESCALATE);
    await h.tick(ESCALATE + MINUTE);
    expect(posts()).toEqual([]);
  });
});

describe("an Escalation whose recipients all go before a retry", () => {
  const DMS = "/chat/v1/conversations/privateMessage/";
  const OWNER: FakeUser = { userId: 10, firstName: "Olive", lastName: "Owner", userType: "owner" };
  const EXCLUDE_ALL = { EXCLUDED_ADMIN_IDS: `${OWNER.userId},${ADMIN.userId}` };

  it("isn't reported when one of them already got it", async () => {
    setUp({ EXCLUDED_ADMIN_IDS: "" });
    h.ct.addUser({ ...OWNER });
    await reminded(JORDAN);
    h.ct.failNext("POST", `${DMS}${OWNER.userId}`, 503);
    await h.tick(ESCALATE);
    expect(escalatedTo()).toEqual([ADMIN.userId]);
    h.configure(EXCLUDE_ALL);
    for (let m = 1; m <= 5; m++) await h.tick(ESCALATE + m * MINUTE);
    expect(posts()).toEqual([]);
  });

  it("is listed as unconfirmed, not as not escalated, when a send got no answer", async () => {
    setUp({ EXCLUDED_ADMIN_IDS: "" });
    await reminded(JORDAN);
    h.ct.failNext("POST", `${DMS}${ADMIN.userId}`, null);
    await h.tick(ESCALATE);
    h.configure(EXCLUDE_ALL);
    for (let m = 1; m <= 15; m++) await h.tick(ESCALATE + m * MINUTE);
    expect(posts()).toEqual([expect.stringContaining("Unconfirmed: 1 escalation (Jordan Lee)\n")]);
  });
});

describe("the all clear", () => {
  it("follows the next Escalation with a recipient, listing who wasn't escalated to follow up by hand", async () => {
    await missed(JORDAN);
    await h.tick(ESCALATE + MINUTE);
    await missed(CASEY, LATER);
    expect(escalatedTo()).toEqual([MANAGER.userId]);
    await h.tick(ESCALATE + LATER + MINUTE);
    await h.tick(ESCALATE + LATER + 2 * MINUTE);
    expect(posts()).toEqual([
      alertFor("1 missed form (Jordan Lee)"),
      "ALL CLEAR\n\n" +
        "Escalations have someone to go to again.\n" +
        "Not escalated:\n" +
        "- Escalation: Jordan Lee, Tue 6 Oct\n\n" +
        "Action: follow these up by hand if needed.",
    ]);
  });
});

describe("the 24-hour hold", () => {
  it("holds back a second alert within 24 hours, but its Missed Form still reaches the next all clear", async () => {
    await missed(JORDAN);
    await h.tick(ESCALATE + MINUTE);
    await missed(CASEY, LATER);
    await h.tick(ESCALATE + LATER + MINUTE);
    expect(posts()).toHaveLength(2);

    await missed(AVERY, 2 * LATER);
    await h.tick(ESCALATE + 2 * LATER + MINUTE);
    expect(posts()).toHaveLength(2);
    await missed(CASEY, 3 * LATER);
    await h.tick(ESCALATE + 3 * LATER + MINUTE);
    expect(posts()).toHaveLength(3);
    expect(posts()[2]).toContain("Not escalated:\n- Escalation: Avery Ng, Tue 6 Oct\n\n");
  });
});
