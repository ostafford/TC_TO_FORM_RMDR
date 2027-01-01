/**
 * #22: every way a Shift ends gets checked, not just a normal clock-out, and
 * corrections never cause repeat messages. User stories 29, 32, 33 and 34 on #19.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { FORM_ID, deletion, formSubmission, harness, manualBreak, resetDb, timeActivity } from "./harness.js";

// Tue 6 Oct 2026, 9:00 am to 5:02 pm in Sydney (AEDT, UTC+11).
const START = Date.UTC(2026, 9, 5, 22, 0) / 1000;
const END = Date.UTC(2026, 9, 6, 6, 2) / 1000;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const GRACE = 30 * MINUTE;

const JORDAN = { userId: 501, firstName: "Jordan", lastName: "Lee" };

let h: ReturnType<typeof harness>;

beforeEach(async () => {
  await resetDb();
  h = harness();
  h.ct.addUser(JORDAN).addForm(FORM_ID, "Daily Safety Checklist");
});

const event = (eventType: string, over: Partial<Parameters<typeof timeActivity>[0]> = {}) =>
  timeActivity({ eventType, userId: JORDAN.userId, id: "ta-1", start: START, end: END, ...over });

const clockIn = () => timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START });

const checks = () => h.ct.callsTo("GET", `/forms/v1/forms/${FORM_ID}/form-submissions`);

describe("every way a Shift ends leads to the same check as a clock-out", () => {
  it.each([
    "clock_out",
    "auto_clock_out",
    "admin_add",
    "admin_edit",
    "admin_approved_add_request",
    "admin_approved_edit_request",
    "auto_approved_add_request",
    "auto_approved_edit_request",
    "admin_approved_clock_out_outside_geo_fence_request",
    "auto_approved_clock_out_outside_geo_fence_request",
    "admin_approved_clock_out_without_nfc_request",
    "auto_approved_clock_out_without_nfc_request",
  ])("%s", async (eventType) => {
    expect((await h.webhook(event(eventType))).status).toBe(200);
    await h.tick(END + GRACE - MINUTE);
    expect(h.ct.calls).toEqual([]);

    await h.tick(END + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(END + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("Connecteam's own auto clock-out at the Scheduled Shift's end", async () => {
    await h.webhook(event("auto_clock_out", { isAutoClockOut: true }));
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("a clock-in alone is not an end", async () => {
    await h.webhook(clockIn());
    await h.tick(START + 24 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });
});

describe("requests are only asks, and are ignored", () => {
  it.each([
    "user_add_request",
    "user_edit_request",
    "user_delete_request",
    "admin_declined_add_request",
    "admin_declined_edit_request",
  ])("%s", async (eventType) => {
    expect((await h.webhook(event(eventType))).status).toBe(200);
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("a user_delete_request doesn't cancel the Shift", async () => {
    await h.webhook(event("clock_out"));
    await h.webhook(deletion({ eventType: "user_delete_request", userId: JORDAN.userId, id: "ta-1", at: END + MINUTE }));
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });
});

describe("a Shift first known more than 24 hours after its recorded end", () => {
  it("is never checked: no Reminder, then or later", async () => {
    await h.webhook(event("admin_add"), { at: END + 24 * HOUR + 1 });
    await h.tick(END + 24 * HOUR + MINUTE);
    await h.tick(END + 48 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });

  it("is checked when known exactly 24 hours after", async () => {
    await h.webhook(event("admin_add"), { at: END + 24 * HOUR });
    await h.tick(END + 24 * HOUR + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("counts from when the Shift was first known, so one seen at its clock-in is checked however late it ends", async () => {
    await h.webhook(clockIn());
    // An Admin adds the forgotten clock-out two days later.
    await h.webhook(event("admin_edit"), { at: END + 48 * HOUR });
    await h.tick(END + 48 * HOUR + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("isn't brought back by a later edit", async () => {
    await h.webhook(event("admin_add"), { at: END + 30 * HOUR });
    await h.webhook(event("admin_edit", { end: END + HOUR }), { at: END + 31 * HOUR });
    await h.tick(END + 32 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });
});

describe("an edit to a Shift", () => {
  it("already reminded, with new times, doesn't start a second check", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    const calls = h.ct.calls.length;

    await h.webhook(event("admin_edit", { start: START - HOUR, end: END + HOUR }), { at: END + 2 * HOUR });
    await h.tick(END + 2 * HOUR + MINUTE);
    await h.tick(END + HOUR + GRACE + MINUTE);
    expect(h.ct.calls).toHaveLength(calls);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("already credited with a submission doesn't start a second check", async () => {
    h.ct.submit({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: END });
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);

    await h.webhook(event("admin_edit", { end: END + HOUR }), { at: END + 2 * HOUR });
    await h.tick(END + HOUR + GRACE + MINUTE);
    expect(checks()).toHaveLength(1);
    expect(h.ct.dms).toEqual([]);
  });

  it("before its check moves the Grace Period to the corrected end", async () => {
    await h.webhook(event("clock_out"));
    await h.webhook(event("admin_edit", { end: END + HOUR }), { at: END + 10 * MINUTE });

    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);

    await h.tick(END + HOUR + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(END + HOUR + GRACE)]);
    expect(h.ct.dms[0]?.text).toContain("Shift: Tue 6 Oct, 9:00 am – 6:02 pm\n");
  });

  it("older than one already applied, re-sent after it, is ignored: the newer times stay (#83)", async () => {
    await h.webhook(event("clock_out"));
    // The first edit's delivery got a 5xx, so it was never stored; Connecteam re-sends it after the second.
    const first = { ...event("admin_edit", { end: END + 2 * HOUR }), eventTimestamp: END + 5 * MINUTE };
    const second = { ...event("admin_edit", { end: END + HOUR }), eventTimestamp: END + 10 * MINUTE };
    await h.webhook(second);
    await h.webhook(first, { at: END + 15 * MINUTE });

    await h.tick(END + HOUR + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(END + HOUR + GRACE)]);
    expect(h.ct.dms[0]?.text).toContain("Shift: Tue 6 Oct, 9:00 am – 6:02 pm\n");
  });

  it("to the start before its check moves the submission window's start", async () => {
    await h.webhook(event("clock_out"));
    await h.webhook(event("admin_edit", { start: START - HOUR }), { at: END + 10 * MINUTE });
    await h.tick(END + GRACE);
    expect(checks().map((c) => c.query.submittingStartTimestamp)).toEqual([String(START - HOUR)]);
  });
});

describe("a geofence approval that deletes and recreates the record with a new id", () => {
  const approval = (over: Partial<Parameters<typeof timeActivity>[0]> = {}) =>
    event("admin_approved_clock_out_outside_geo_fence_request", { id: "ta-2", ...over });
  const deleteOriginal = (at: number) => deletion({ userId: JORDAN.userId, id: "ta-1", at });

  it("after the Reminder doesn't start a second check", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    const calls = h.ct.calls.length;

    await h.webhook(deleteOriginal(END + 2 * HOUR));
    await h.webhook(approval(), { at: END + 2 * HOUR });
    await h.tick(END + 2 * HOUR + GRACE);
    expect(h.ct.calls).toHaveLength(calls);
  });

  it("of a Shift still open gets one check, whichever arrives first", async () => {
    for (const order of ["approval first", "delete first"] as const) {
      await resetDb();
      h = harness();
      h.ct.addUser(JORDAN).addForm(FORM_ID, "Daily Safety Checklist");

      await h.webhook(clockIn());
      if (order === "approval first") {
        await h.webhook(approval());
        await h.webhook(deleteOriginal(END + MINUTE));
      } else {
        await h.webhook(deleteOriginal(END));
        await h.webhook(approval());
      }
      await h.tick(END + GRACE);
      await h.tick(END + GRACE + MINUTE);
      expect(h.ct.dms, order).toHaveLength(1);
    }
  });
});

describe("a Shift restored after its Grace Period (#162)", () => {
  const RESTORED = END + 3 * HOUR;
  const submitted = (at: number) => {
    const s = { formSubmissionId: `s-${at}`, formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: at };
    h.ct.submit(s);
    return s;
  };
  const deleteShift = () => h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: END + MINUTE }));
  /** A geofence approval recreates the record under a new id. */
  const restoreShift = (at = RESTORED) =>
    h.webhook(event("admin_approved_clock_out_outside_geo_fence_request", { id: "ta-2" }), { at });

  it("with a form submitted while it was deleted, gets no Reminder and no Escalation", async () => {
    h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
    await h.webhook(event("clock_out"));
    await deleteShift();
    await h.webhook(formSubmission(submitted(END + 2 * HOUR)));
    await restoreShift();
    await h.tick(RESTORED + MINUTE);
    await h.tick(RESTORED + 5 * HOUR);
    expect(h.ct.dms).toEqual([]);
  });

  it("with nothing submitted, still gets its Reminder", async () => {
    await h.webhook(event("clock_out"));
    await deleteShift();
    await restoreShift();
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
  });

  it("leaves a form submitted during another Shift to that Shift", async () => {
    await h.webhook(event("clock_out"));
    await deleteShift();
    const later = { start: END + HOUR, end: END + 4 * HOUR };
    await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-later", start: later.start }));
    // No form_submission webhook: the restored Shift's check is first to see it.
    submitted(END + 2 * HOUR);
    await restoreShift();
    await h.tick(RESTORED + MINUTE);
    await h.webhook(event("clock_out", { id: "ta-later", ...later }));
    await h.tick(later.end + GRACE);
    expect(h.ct.dms.map((d) => d.text.match(/Shift: .*/)?.[0])).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
  });

  it("counts a form submitted while it was deleted when its webhook arrives after the restore", async () => {
    await h.webhook(event("clock_out"));
    await deleteShift();
    const s = submitted(END + 2 * HOUR);
    await restoreShift();
    await h.webhook(formSubmission(s), { at: RESTORED + 10 });
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.calls).toEqual([]);
  });

  it("with a manual break in it, counts a form submitted while it was deleted", async () => {
    const lunch = { start: START + 3 * HOUR, end: START + 4 * HOUR };
    const morning = { start: START, end: lunch.start };
    const afternoon = { start: lunch.end, end: END };
    await h.webhook(event("clock_out", { id: "ta-am", ...morning }));
    await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
    await h.webhook(event("clock_out", { id: "ta-pm", ...afternoon }));
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-am", at: END + MINUTE }));
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-pm", at: END + MINUTE }));
    submitted(END + 2 * HOUR);
    await h.webhook(event("admin_add", { id: "ta-am-2", ...morning }), { at: RESTORED });
    await h.webhook(event("admin_add", { id: "ta-pm-2", ...afternoon }), { at: RESTORED });
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.dms).toEqual([]);
    expect(checks()).toHaveLength(1);
  });

  it("a later edit to its end doesn't lose a form submitted while it was deleted", async () => {
    await h.webhook(event("clock_out"));
    await deleteShift();
    submitted(END + 2 * HOUR);
    await restoreShift();
    await h.webhook({ ...event("admin_edit", { id: "ta-2", end: END - HOUR }), eventTimestamp: RESTORED + 10 });
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.dms).toEqual([]);
  });
});

describe("a Shift restored as a record we don't know (#164)", () => {
  const RESTORED = END + 3 * HOUR;
  const submitted = (at: number) =>
    h.ct.submit({ formSubmissionId: `s-${at}`, formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: at });
  const remove = (id: string, at = END + MINUTE) => h.webhook(deletion({ userId: JORDAN.userId, id, at }));
  const add = (id: string, times: { start: number; end: number }, at: number) => h.webhook(event("admin_add", { id, ...times }), { at });
  const remindedOf = () => h.ct.dms.map((d) => d.text.match(/Shift: .*/)?.[0]);

  const lunch = { start: START + 3 * HOUR, end: START + 4 * HOUR };
  const parts = { am: { start: START, end: lunch.start }, pm: { start: lunch.end, end: END } };
  type Part = keyof typeof parts;
  const other = (p: Part): Part => (p === "am" ? "pm" : "am");

  describe.each([
    ["later", START + 5 * MINUTE],
    ["earlier", START - 5 * MINUTE],
  ])("with its start corrected to %s", (_, start) => {
    it("counts a form submitted while it was deleted", async () => {
      await h.webhook(event("clock_out"));
      await remove("ta-1");
      submitted(END + 2 * HOUR);
      await add("ta-2", { start, end: END }, RESTORED);
      await h.tick(RESTORED + MINUTE);
      await h.tick(RESTORED + 5 * HOUR);
      expect(h.ct.dms).toEqual([]);
    });

    it("gets one Reminder when nothing was submitted", async () => {
      await h.webhook(event("clock_out"));
      await remove("ta-1");
      await add("ta-2", { start, end: END }, RESTORED);
      await h.tick(RESTORED + MINUTE);
      await h.tick(RESTORED + 2 * MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });
  });

  it("under its old id with a corrected start, counts a form submitted while it was deleted", async () => {
    await h.webhook(event("clock_out"));
    await remove("ta-1");
    submitted(END + 2 * HOUR);
    await h.webhook({ ...event("admin_edit", { start: START + 5 * MINUTE }), eventTimestamp: RESTORED });
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.dms).toEqual([]);
  });

  it("already reminded before it was deleted, isn't reminded again", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    await remove("ta-1", END + HOUR);
    await add("ta-2", { start: START - 5 * MINUTE, end: END }, RESTORED);
    await h.tick(RESTORED + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  describe("in two parts around a manual break, with a cron run between them", () => {
    /** `recorded` is the part recorded first; the parts are joined once the break is known. */
    async function restoreInParts(recorded: Part, deletedFirst: Part, restoredFirst: Part, submit: boolean) {
      for (const p of [recorded, other(recorded)]) await h.webhook(event("clock_out", { id: `ta-${p}`, ...parts[p] }), { at: END });
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }), { at: END });
      await remove(`ta-${deletedFirst}`);
      await remove(`ta-${other(deletedFirst)}`, END + 2 * MINUTE);
      if (submit) submitted(END + 2 * HOUR);
      await add(`ta-${restoredFirst}-2`, parts[restoredFirst], RESTORED);
      await h.tick(RESTORED + MINUTE);
      await add(`ta-${other(restoredFirst)}-2`, parts[other(restoredFirst)], RESTORED + 2 * MINUTE);
      await h.tick(RESTORED + 3 * MINUTE);
    }

    const orders = (["am", "pm"] as const).flatMap((recorded) =>
      (["am", "pm"] as const).flatMap((deleted) => (["am", "pm"] as const).map((restored) => [recorded, deleted, restored] as const)),
    );

    it.each(orders)("counts the form: %s recorded, %s deleted and %s restored first", async (...order) => {
      await restoreInParts(...order, true);
      expect(h.ct.dms).toEqual([]);
    });

    it.each(orders)("sends one Reminder with no form: %s recorded, %s deleted and %s restored first", async (...order) => {
      await restoreInParts(...order, false);
      expect(h.ct.dms).toHaveLength(1);
    });
  });

  describe("one record restored as two parts, with a cron run between them (#166)", () => {
    const deleteWhole = async () => {
      await h.webhook(event("clock_out"));
      await remove("ta-1");
    };
    const addBreak = () => h.webhook(manualBreak({ eventType: "admin_add", userId: JORDAN.userId, id: "br-1", ...lunch }), { at: RESTORED });
    async function restoreInParts(first: Part) {
      await add(`ta-${first}`, parts[first], RESTORED);
      await h.tick(RESTORED + MINUTE);
      await add(`ta-${other(first)}`, parts[other(first)], RESTORED + 2 * MINUTE);
      await h.tick(RESTORED + 3 * MINUTE);
    }

    describe.each(["am", "pm"] as const)("%s first", (first) => {
      it("sends one Reminder with no form", async () => {
        await deleteWhole();
        await addBreak();
        await restoreInParts(first);
        expect(h.ct.dms).toHaveLength(1);
      });

      it("sends none when a form was submitted while it was deleted", async () => {
        await deleteWhole();
        submitted(END + 2 * HOUR);
        await addBreak();
        await restoreInParts(first);
        expect(h.ct.dms).toEqual([]);
      });

      it("sends one for each part with no break between them", async () => {
        await deleteWhole();
        await restoreInParts(first);
        expect(h.ct.dms).toHaveLength(2);
      });
    });

    it("sends one Reminder when the break arrives last, before the second part's check", async () => {
      await deleteWhole();
      await add("ta-pm", parts.pm, RESTORED);
      await h.tick(RESTORED + MINUTE);
      await add("ta-am", parts.am, RESTORED + 2 * MINUTE);
      await addBreak();
      await h.tick(RESTORED + 3 * MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it.each(["am", "pm"] as const)("doesn't send a second Reminder when the first, for %s, got no answer", async (first) => {
      await deleteWhole();
      await addBreak();
      h.ct.failNext("POST", "/chat/", null);
      await restoreInParts(first);
      await h.tick(RESTORED + 20 * MINUTE);
      // It may have gone out, so it's never sent again.
      expect(h.ct.callsTo("POST", `/chat/v1/conversations/privateMessage/${JORDAN.userId}`)).toHaveLength(1);
    });

    it.each([
      ["the other part", "pm"],
      ["the break", "am"],
    ] as const)("sends one Reminder when %s arrives during the check of a part", async (late, checked) => {
      await deleteWhole();
      if (late === "the other part") await addBreak();
      else {
        await add(`ta-${other(checked)}`, parts[other(checked)], RESTORED);
        await h.tick(RESTORED + MINUTE);
      }
      await add(`ta-${checked}`, parts[checked], RESTORED + MINUTE);
      const stall = h.ct.stallNext("GET", "/users/v1/users");
      const check = h.tick(RESTORED + 2 * MINUTE);
      await stall.reached;
      if (late === "the other part") await add(`ta-${other(checked)}`, parts[other(checked)], RESTORED + 2 * MINUTE);
      else await addBreak();
      stall.release(null);
      await check;
      await h.tick(RESTORED + 3 * MINUTE);
      await h.tick(RESTORED + 10 * MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("sends one Escalation, for the whole Shift", async () => {
      h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
      await deleteWhole();
      await addBreak();
      await restoreInParts("pm");
      await h.tick(RESTORED + 15 * HOUR);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId, 20]);
      expect(remindedOf()[1]).toBe("Shift: Tue 6 Oct, 9:00 am – 5:02 pm");
    });

    it("sends no Escalation when the form was submitted during the part restored last", async () => {
      h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
      await deleteWhole();
      // No form_submission webhook: only a check can find it.
      submitted(START + HOUR);
      await addBreak();
      await restoreInParts("pm");
      await h.tick(RESTORED + 15 * HOUR);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
    });
  });

  describe("isn't mistaken for a different Shift the same day", () => {
    it.each([
      ["after it", { start: END + HOUR, end: END + 2 * HOUR }],
      ["overlapping its end by a few minutes", { start: END - 5 * MINUTE, end: END + 2 * HOUR }],
    ])("worked %s", async (_, times) => {
      await h.webhook(event("clock_out"));
      await remove("ta-1");
      submitted(END + 30 * MINUTE + GRACE);
      await add("ta-1b", { start: START, end: END }, RESTORED);
      await add("ta-other", times, RESTORED);
      await h.tick(RESTORED + MINUTE);
      // One form, two Shifts: exactly one of them is still owed.
      expect(h.ct.dms).toHaveLength(1);
    });

    it("recorded before the deleted one is restored: each gets its own Reminder", async () => {
      await h.webhook(event("clock_out"));
      await remove("ta-1");
      await add("ta-other", { start: END - 5 * MINUTE, end: END + 2 * HOUR }, RESTORED);
      await h.webhook(event("admin_add", { id: "ta-2" }), { at: RESTORED + 1 });
      await h.tick(RESTORED + MINUTE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 4:57 pm – 7:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });

    it("when a record that ran on too long is replaced by two Shifts", async () => {
      // Never clocked out of the first: one record covers both.
      await h.webhook(event("clock_out", { end: END + 4 * HOUR }));
      await remove("ta-1", END + 4 * HOUR + MINUTE);
      await add("ta-first", { start: START, end: END }, END + 5 * HOUR);
      await add("ta-second", { start: END + 2 * HOUR, end: END + 4 * HOUR }, END + 5 * HOUR);
      await h.tick(END + 5 * HOUR + MINUTE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 9:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });

    it("when those two Shifts are added at the same moment", async () => {
      await h.webhook(event("clock_out", { end: END + 4 * HOUR }));
      await remove("ta-1", END + 4 * HOUR + MINUTE);
      await Promise.all([
        add("ta-first", { start: START, end: END }, END + 5 * HOUR),
        add("ta-second", { start: END + 2 * HOUR, end: END + 4 * HOUR }, END + 5 * HOUR),
      ]);
      await h.tick(END + 5 * HOUR + MINUTE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 9:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });

    it("when the first of them arrived before the delete", async () => {
      await h.webhook(event("clock_out", { end: END + 4 * HOUR }));
      await add("ta-first", { start: START, end: END + 4 * HOUR }, END + 4 * HOUR + MINUTE);
      await remove("ta-1", END + 4 * HOUR + 2 * MINUTE);
      await h.webhook({ ...event("admin_edit", { id: "ta-first" }), eventTimestamp: END + 5 * HOUR });
      await add("ta-second", { start: END + 2 * HOUR, end: END + 4 * HOUR }, END + 5 * HOUR);
      await h.tick(END + 5 * HOUR + MINUTE);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 9:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });

    it("when the deleted one was a stray few minutes of it", async () => {
      const stray = { start: START + 3 * HOUR, end: START + 3 * HOUR + 2 * MINUTE };
      await h.webhook(event("clock_out", { id: "ta-stray", ...stray }));
      await h.tick(stray.end + GRACE);
      await remove("ta-stray", stray.end + HOUR);
      await add("ta-day", { start: START, end: END }, END);
      await h.tick(END + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 12:00 pm – 12:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });
  });
});

describe("a Shift replaced by a new record with an earlier start (#167)", () => {
  const ADMIN = { userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" as const };
  const NEXT_MORNING = END + 16 * HOUR;
  const REPLACED = END + 2 * HOUR;
  const earlier = { start: START - 5 * MINUTE, end: END };
  const submitted = (at: number) => {
    const s = { formSubmissionId: `s-${at}`, formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: at };
    h.ct.submit(s);
    return s;
  };
  const add = (id: string, times: { start: number; end: number }, at: number) => h.webhook(event("admin_add", { id, ...times }), { at });
  const remove = (id: string, at: number) => h.webhook(deletion({ userId: JORDAN.userId, id, at }));
  const remindedOf = () => h.ct.dms.map((d) => d.text.match(/Shift: .*/)?.[0]);

  type Order = "new record first" | "delete first";
  /** Replace ta-1 with ta-2, the two webhooks in the given order. */
  async function replace(order: Order, at = REPLACED, times = earlier) {
    if (order === "new record first") await add("ta-2", times, at);
    await remove("ta-1", at);
    if (order === "delete first") await add("ta-2", times, at);
  }

  describe.each(["new record first", "delete first"] as const)("%s", (order) => {
    it("already reminded, isn't reminded again", async () => {
      await h.webhook(event("clock_out"));
      await h.tick(END + GRACE);
      await replace(order);
      await h.tick(REPLACED + MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("still gets its one Escalation", async () => {
      h.ct.addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
      await h.webhook(event("clock_out"));
      await h.tick(END + GRACE);
      await replace(order, END + HOUR);
      await h.tick(END + HOUR + MINUTE);
      await h.tick(END + 20 * HOUR);
      await h.tick(END + 21 * HOUR);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId, 20]);
    });

    it("with a form already credited, gets no Reminder", async () => {
      await h.webhook(event("clock_out"));
      await h.webhook(formSubmission(submitted(END + 10 * MINUTE)));
      await replace(order);
      await h.tick(REPLACED + MINUTE);
      expect(h.ct.dms).toEqual([]);
    });

    it("before its check, gets one Reminder, for the new times", async () => {
      await h.webhook(event("clock_out"));
      await replace(order, END + 10 * MINUTE);
      await h.tick(END + GRACE);
      await h.tick(END + GRACE + MINUTE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 8:55 am – 5:02 pm"]);
    });

    it("reminded while still clocked in, isn't reminded again", async () => {
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: START, end: END, userId: JORDAN.userId });
      await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START, schedulerShiftId }));
      await h.tick(START + MINUTE);
      await h.tick(END);
      await h.tick(END + GRACE);
      expect(h.ct.dms).toHaveLength(1);
      await replace(order);
      await h.tick(REPLACED + MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it.each([
      ["before it, overlapping by a few minutes", { start: START - 4 * HOUR, end: START + 5 * MINUTE }, "Shift: Tue 6 Oct, 5:00 am – 9:05 am"],
      ["after it", { start: END + HOUR, end: END + 90 * MINUTE }, "Shift: Tue 6 Oct, 6:02 pm – 6:32 pm"],
    ])("a different Shift the same day, %s, still gets its own Reminder", async (_, times, line) => {
      await h.webhook(event("clock_out"));
      await h.tick(END + GRACE);
      await replace(order, REPLACED, times);
      await h.tick(REPLACED + MINUTE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", line]);
    });
  });

  it("isn't reminded again when both are handled at the same moment", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    await Promise.all([add("ta-2", earlier, REPLACED), remove("ta-1", REPLACED)]);
    await h.tick(REPLACED + MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("isn't reminded again when a cron run comes before the delete", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    await add("ta-2", earlier, REPLACED);
    await h.tick(REPLACED + MINUTE);
    await remove("ta-1", REPLACED + 2 * MINUTE);
    await h.tick(REPLACED + 3 * MINUTE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("a different Shift still clocked in when the old one is deleted gets its own Reminder", async () => {
    const evening = { start: END - 4 * MINUTE, end: END + 4 * HOUR };
    await h.webhook(event("clock_out"));
    await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-evening", start: evening.start }));
    await h.tick(END + GRACE);
    await remove("ta-1", END + GRACE + MINUTE);
    await h.webhook(event("clock_out", { id: "ta-evening", ...evening }));
    await h.tick(evening.end + GRACE);
    expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", "Shift: Tue 6 Oct, 4:58 pm – 9:02 pm"]);
  });

  it("a different Shift, in hours the old one no longer covers since an edit, gets its own Reminder", async () => {
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    await h.webhook({ ...event("admin_edit", { start: START + 4 * HOUR }), eventTimestamp: REPLACED });
    await add("ta-morning", { start: START - 5 * MINUTE, end: START + 3 * HOUR }, REPLACED + MINUTE);
    await h.tick(REPLACED + 2 * MINUTE);
    expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", "Shift: Tue 6 Oct, 8:55 am – 12:00 pm"]);
  });

  describe("a different Shift, whose short first part falls within the old one (#195)", () => {
    const supper = { start: END + 3 * MINUTE, end: END + 33 * MINUTE };
    const end = END + 5 * HOUR;
    const DAY = "Shift: Tue 6 Oct, 9:00 am – 5:02 pm";
    const EVENING = "Shift: Tue 6 Oct, 4:57 pm – 10:02 pm";
    const firstPart = () => h.webhook(event("clock_out", { id: "ta-eve-1", start: END - 5 * MINUTE, end: supper.start }));
    const secondPart = () => h.webhook(event("clock_out", { id: "ta-eve-2", start: supper.end, end }));

    it("gets its own Reminder", async () => {
      await h.webhook(event("clock_out"));
      await firstPart();
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...supper }));
      await h.tick(END + GRACE);
      await secondPart();
      await remove("ta-1", end + MINUTE);
      await h.tick(end + GRACE);
      expect(remindedOf()).toEqual([DAY, EVENING]);
    });

    it("gets its own Reminder when the old one is deleted during its break", async () => {
      await h.webhook(event("clock_out"));
      await firstPart();
      await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: supper.start }));
      await h.tick(END + GRACE);
      await remove("ta-1", END + GRACE + MINUTE);
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...supper }));
      await secondPart();
      await h.tick(end + GRACE);
      expect(remindedOf()).toEqual([DAY, EVENING]);
    });

    it.each(["during its break", "just after its break, before the next part arrives"])("gets its own Reminder when the old one, with its form sent, is deleted %s (#198)", async (when) => {
      const endBreak = () => h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...supper }));
      await h.webhook(event("clock_out"));
      await firstPart();
      await h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: supper.start }));
      await h.webhook(formSubmission(submitted(END + 10 * MINUTE)));
      await h.tick(END + GRACE);
      if (when !== "during its break") await endBreak();
      await remove("ta-1", END + GRACE + MINUTE);
      if (when === "during its break") await endBreak();
      await secondPart();
      await h.tick(end + GRACE);
      expect(remindedOf()).toEqual([EVENING]);
    });

    it("gets its own Reminder when its later end is saved at the same moment as the delete", async () => {
      await h.webhook(event("clock_out"));
      await firstPart();
      await h.tick(END + GRACE);
      h.beforeFold = async () => {
        await h.webhook({ ...event("admin_edit", { id: "ta-eve-1", start: END - 5 * MINUTE, end }), eventTimestamp: END + GRACE + MINUTE });
      };
      await remove("ta-1", END + GRACE + MINUTE);
      expect(h.beforeFold).toBeNull();
      await h.tick(end + GRACE);
      expect(remindedOf()).toEqual([DAY, EVENING]);
    });
  });

  describe("recorded during the old one's Grace Period, and ending later", () => {
    const later = { start: START - 5 * MINUTE, end: END + 10 * MINUTE };

    it("isn't reminded again when the delete comes after the old one's Reminder", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      expect(h.ct.dms).toHaveLength(1);
      await remove("ta-1", END + GRACE + MINUTE);
      await h.tick(later.end + GRACE);
      await h.tick(later.end + GRACE + MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("isn't reminded again when the delete arrives while the old one's Reminder is being sent", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      const stall = h.ct.stallNext("POST", "/chat/");
      const check = h.tick(END + GRACE);
      await stall.reached;
      await remove("ta-1", END + GRACE);
      stall.release(null);
      await check;
      await h.tick(later.end + GRACE);
      await h.tick(later.end + GRACE + MINUTE);
      expect(h.ct.callsTo("POST", `/chat/v1/conversations/privateMessage/${JORDAN.userId}`)).toHaveLength(1);
    });

    it("isn't reminded again when Connecteam re-sends a delete that failed halfway", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      const gone = deletion({ userId: JORDAN.userId, id: "ta-1", at: END + GRACE + MINUTE });
      h.failSql = /DELETE FROM shift_segments/;
      await expect(h.webhook(gone)).rejects.toThrow("D1_ERROR");
      h.failSql = null;
      await h.webhook(gone);
      await h.tick(later.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("keeps its Reminder Task, which closes when the form arrives", async () => {
      h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
      h.ct.addUser(JORDAN).addForm(FORM_ID, "Daily Safety Checklist");
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      await h.tick(END + GRACE + MINUTE);
      await remove("ta-1", END + GRACE + 2 * MINUTE);
      await h.tick(later.end + GRACE);
      expect([...h.ct.tasks.values()].map((t) => t.status)).toEqual(["published"]);
      await h.webhook(formSubmission(submitted(END + HOUR)));
      await h.tick(END + HOUR + MINUTE);
      expect([...h.ct.tasks.values()].map((t) => t.status)).toEqual(["completed"]);
    });

    it("in two parts around a break, isn't reminded again", async () => {
      const lunch = { start: START + 3 * HOUR, end: START + 4 * HOUR };
      await h.webhook(event("clock_out"));
      await add("ta-am", { start: later.start, end: lunch.start }, END + 15 * MINUTE);
      await h.webhook(manualBreak({ eventType: "admin_add", userId: JORDAN.userId, id: "br-1", ...lunch }), { at: END + 15 * MINUTE });
      await add("ta-pm", { start: lunch.end, end: later.end }, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      await remove("ta-1", END + GRACE + MINUTE);
      await h.tick(later.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("keeps its own check when the delete is older than the old one's last edit, so ignored", async () => {
      await h.webhook({ ...event("admin_edit"), eventTimestamp: END + 5 * MINUTE });
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: END + MINUTE }), { at: END + GRACE + MINUTE });
      await h.tick(later.end + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", "Shift: Tue 6 Oct, 8:55 am – 5:12 pm"]);
    });

    it("keeps its own check when an edit that outdates the delete is handled at the same moment", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      h.beforeFold = async () => {
        await h.webhook({ ...event("admin_edit"), eventTimestamp: END + GRACE + 2 * MINUTE });
      };
      await remove("ta-1", END + GRACE + MINUTE);
      expect(h.beforeFold).toBeNull();
      await h.tick(later.end + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", "Shift: Tue 6 Oct, 8:55 am – 5:12 pm"]);
    });

    it("isn't reminded again when an edit to it is handled at the same moment as the delete", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      const edited = { ...later, end: later.end + 5 * MINUTE };
      h.beforeFold = async () => {
        await h.webhook({ ...event("admin_edit", { id: "ta-2", ...edited }), eventTimestamp: END + GRACE + MINUTE });
      };
      await remove("ta-1", END + GRACE + MINUTE);
      expect(h.beforeFold).toBeNull();
      await h.tick(edited.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("leaves a different Shift, overlapping it by a few minutes, its own check", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-other", { start: END - 5 * MINUTE, end: END + 2 * HOUR }, END + 10 * MINUTE);
      await h.tick(END + GRACE);
      await remove("ta-1", END + GRACE + MINUTE);
      await h.tick(END + 2 * HOUR + GRACE);
      expect(remindedOf()).toEqual(["Shift: Tue 6 Oct, 9:00 am – 5:02 pm", "Shift: Tue 6 Oct, 4:57 pm – 7:02 pm"]);
    });

    it("replacing one never clocked out of, isn't reminded again", async () => {
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: START, end: END, userId: JORDAN.userId });
      await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START, schedulerShiftId }));
      await h.tick(START + MINUTE);
      await h.tick(END);
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      expect(h.ct.dms).toHaveLength(1);
      await remove("ta-1", END + GRACE + MINUTE);
      await h.tick(later.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it.each([
      ["ta-am", "ta-pm"],
      ["ta-pm", "ta-am"],
    ])("replacing two parts around a break, %s deleted first, isn't reminded again", async (first, second) => {
      const lunch = { start: START + 3.5 * HOUR, end: START + 4.5 * HOUR };
      await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
      await h.webhook(event("clock_out", { id: "ta-pm", start: lunch.end, end: END }));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      expect(h.ct.dms).toHaveLength(1);
      await remove(first, END + GRACE + MINUTE);
      await remove(second, END + GRACE + MINUTE);
      await h.tick(later.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it("whose place another record in the Shift already took keeps its own check", async () => {
      // Never clocked out of the first: one record covers both.
      await h.webhook(event("clock_out", { end: END + 4 * HOUR }));
      await add("ta-first", { start: START, end: END }, END + 4 * HOUR + MINUTE);
      await add("ta-second", { start: END + 2 * HOUR, end: END + 4 * HOUR }, END + 4 * HOUR + MINUTE);
      await remove("ta-1", END + 4 * HOUR + 2 * MINUTE);
      await h.tick(END + 5 * HOUR);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 9:02 pm", "Shift: Tue 6 Oct, 9:00 am – 5:02 pm"]);
    });

    it("only one of two new records takes its place: the other gets its own Reminder", async () => {
      // Never clocked out of the first: one record covers both.
      await h.webhook(event("clock_out", { end: END + 4 * HOUR }));
      await add("ta-first", { start: START - 5 * MINUTE, end: END }, END + 4 * HOUR + MINUTE);
      await add("ta-second", { start: END + 2 * HOUR, end: END + 4 * HOUR + 10 * MINUTE }, END + 4 * HOUR + 10 * MINUTE);
      await remove("ta-1", END + 4 * HOUR + 11 * MINUTE);
      await h.tick(END + 5 * HOUR);
      expect(remindedOf().sort()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 9:12 pm", "Shift: Tue 6 Oct, 8:55 am – 5:02 pm"]);
    });
  });

  describe("never clocked out of, with its form already sent (#196)", () => {
    // 9:05 am to 5:00 pm.
    const right = { start: START + 5 * MINUTE, end: END - 2 * MINUTE };
    const SENT = END - 7 * MINUTE;
    const ADDED = END + 8 * MINUTE;
    const open = (id: string, start: number) => h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id, start }));
    const send = (sentAt: number, at = sentAt) => h.webhook(formSubmission(submitted(sentAt)), { at });
    const evening = { start: END + HOUR, end: END + 5 * HOUR };
    const nextDay = { start: START + 24 * HOUR, end: END + 24 * HOUR };
    const reminders = () => h.ct.dms.filter((d) => d.userId === JORDAN.userId).map((d) => d.text.match(/Shift: .*/)?.[0]);
    /** Who was messaged about which Shift, by the next morning. */
    async function messaged() {
      await h.tick(NEXT_MORNING);
      return h.ct.dms.map((d) => [d.userId === ADMIN.userId ? "Escalation" : "Reminder", d.text.match(/Shift: .*/)?.[0]]);
    }

    beforeEach(() => {
      h.ct.addUser(ADMIN);
    });

    it.each([
      ["at the end of it", SENT],
      ["at the start of it", START + 10 * MINUTE],
      ["after it", END + 5 * MINUTE],
    ])("counts a form sent %s: no Reminder, no Escalation", async (_, sentAt) => {
      await open("ta-1", START);
      await send(sentAt);
      await add("ta-2", right, ADDED);
      await remove("ta-1", ADDED + MINUTE);
      await h.tick(right.end + GRACE + MINUTE);
      expect(await messaged()).toEqual([]);
    });

    it("counts it when the delete arrives after the new one's Reminder: no Escalation, and its Reminder Task closes", async () => {
      h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
      h.ct.addUser(JORDAN).addUser(ADMIN).addForm(FORM_ID, "Daily Safety Checklist");
      await open("ta-1", START);
      await send(SENT);
      await add("ta-2", right, ADDED);
      await h.tick(right.end + GRACE);
      expect(h.ct.dms).toHaveLength(1);
      expect([...h.ct.tasks.values()].map((t) => t.status)).not.toContain("completed");
      await remove("ta-1", END + HOUR);
      await h.tick(END + HOUR + MINUTE);
      expect([...h.ct.tasks.values()].map((t) => t.status)).toEqual(["completed"]);
      expect(await messaged()).toEqual([["Reminder", "Shift: Tue 6 Oct, 9:05 am – 5:00 pm"]]);
    });

    describe("when the open one is the part after a break", () => {
      const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
      const afternoon = { start: lunch.end + 5 * MINUTE, end: right.end };

      beforeEach(async () => {
        await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
        await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
        await open("ta-pm", lunch.end);
        await send(SENT);
      });

      it("counts it before the new part's check", async () => {
        await add("ta-2", afternoon, ADDED);
        await remove("ta-pm", ADDED + MINUTE);
        await h.tick(right.end + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });

      it("counts it after the new part's Reminder: no Escalation", async () => {
        await add("ta-2", afternoon, ADDED);
        await h.tick(right.end + GRACE);
        await remove("ta-pm", END + HOUR);
        expect(await messaged()).toEqual([["Reminder", "Shift: Tue 6 Oct, 12:35 pm – 5:00 pm"]]);
      });

      it.each([
        ["ta-am", "ta-pm"],
        ["ta-pm", "ta-am"],
      ])("counts it when one record replaces both parts, %s deleted first", async (first, second) => {
        await add("ta-2", right, ADDED);
        await remove(first, ADDED + MINUTE);
        await remove(second, ADDED + MINUTE);
        await h.tick(right.end + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });
    });

    it("counts it for the part after a break, treated as ending at its planned end", async () => {
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
      h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: START, end: END, userId: JORDAN.userId });
      await h.webhook(event("clock_out", { id: "ta-am", end: lunch.start, schedulerShiftId }));
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
      await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-pm", start: lunch.end, schedulerShiftId }));
      await h.tick(lunch.end + MINUTE);
      await add("ta-2", { start: lunch.end + 5 * MINUTE, end: END - 10 * MINUTE }, END - 5 * MINUTE);
      await h.tick(END);
      await send(END + 5 * MINUTE);
      await h.tick(END + GRACE);
      await remove("ta-pm", END + HOUR);
      expect(await messaged()).toEqual([["Reminder", "Shift: Tue 6 Oct, 12:35 pm – 4:52 pm"]]);
    });

    describe("leaves the form alone for a different Shift", () => {
      const EVENING = "Shift: Tue 6 Oct, 6:02 pm – 10:02 pm";
      // Longer than the time since the open record's clock-in, so only when the form was sent tells it apart.
      const afternoon = { start: START + 4 * HOUR, end: END };
      const AFTERNOON = "Shift: Tue 6 Oct, 1:00 pm – 5:02 pm";
      const NOON = START + 3 * HOUR;
      const NEXT_DAY = "Shift: Wed 7 Oct, 9:00 am – 5:02 pm";

      it.each([
        ["that afternoon", afternoon, AFTERNOON, NOON, NOON],
        ["that afternoon, with the form credited after it", afternoon, AFTERNOON, NOON, afternoon.end + MINUTE],
        ["later that day", evening, EVENING, SENT, SENT],
        ["later that day, with the form credited after it", evening, EVENING, SENT, evening.end + MINUTE],
        ["later that day, with the form sent during it", evening, EVENING, evening.end - 5 * MINUTE, evening.end - 5 * MINUTE],
        ["the next day", nextDay, NEXT_DAY, SENT, SENT],
        ["the next day, with the form credited after it", nextDay, NEXT_DAY, SENT, nextDay.end + MINUTE],
        ["the next day, with the form sent during it", nextDay, NEXT_DAY, nextDay.end - 5 * MINUTE, nextDay.end - 5 * MINUTE],
      ])("%s", async (_, times, line, sentAt, arrivesAt) => {
        await open("ta-1", START);
        if (arrivesAt <= times.end) await send(sentAt, arrivesAt);
        await add("ta-other", times, times.end + 10);
        if (arrivesAt > times.end) await send(sentAt, arrivesAt);
        await remove("ta-1", times.end + 2 * MINUTE);
        await h.tick(times.end + GRACE + MINUTE);
        expect(reminders()).toEqual([line]);
      });

      it.each([
        ["ta-2", "ta-3"],
        ["ta-3", "ta-2"],
      ])("when the right record, a shorter one, is there too (%s, with %s the different one)", async (rightId, otherId) => {
        await open("ta-1", START);
        await send(SENT);
        await add(rightId, { start: START + 5 * MINUTE, end: START + 105 * MINUTE }, END + MINUTE);
        await add(otherId, { start: START + 2 * HOUR, end: END }, END + MINUTE);
        await remove("ta-1", END + 2 * MINUTE);
        await h.tick(END + GRACE + MINUTE);
        expect(reminders()).toEqual(["Shift: Tue 6 Oct, 11:00 am – 5:02 pm"]);
      });

      it("when the right record has the same clock-in, so is in the old Shift already", async () => {
        await open("ta-1", START);
        await send(SENT);
        await add("ta-2", { start: START, end: START + 3 * HOUR }, END);
        await add("ta-other", afternoon, END + MINUTE);
        await remove("ta-1", END + 2 * MINUTE);
        await h.tick(END + GRACE + MINUTE);
        expect(reminders()).toEqual([AFTERNOON]);
      });

      it("when the right record has the same clock-in after a break, so is in the old Shift already", async () => {
        const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
        await h.webhook(event("clock_out", { id: "ta-am", end: lunch.start }));
        await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
        await open("ta-pm", lunch.end);
        await send(START + 6.6 * HOUR);
        await add("ta-2", { start: lunch.end, end: START + 6 * HOUR }, END);
        await add("ta-other", { start: START + 6.5 * HOUR, end: START + 10.5 * HOUR }, START + 10.5 * HOUR);
        await remove("ta-pm", START + 10.5 * HOUR + MINUTE);
        await h.tick(START + 11 * HOUR + MINUTE);
        expect(reminders()).toEqual(["Shift: Tue 6 Oct, 3:30 pm – 7:30 pm"]);
      });

      it("when the right record covers the part before the break too", async () => {
        const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
        await h.webhook(event("clock_out", { id: "ta-am", end: lunch.start }));
        await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
        await open("ta-pm", lunch.end);
        await send(START + 6.6 * HOUR);
        await add("ta-other", { start: START + 6.5 * HOUR, end: START + 10.5 * HOUR }, START + 10.5 * HOUR);
        await h.webhook(event("admin_add", { id: "ta-2", start: START + 5 * MINUTE, end: START + 6 * HOUR }), { at: START + 6.1 * HOUR });
        await remove("ta-am", START + 6.2 * HOUR);
        await remove("ta-pm", START + 6.2 * HOUR);
        await h.tick(START + 11 * HOUR + MINUTE);
        expect(reminders()).toEqual(["Shift: Tue 6 Oct, 3:30 pm – 7:30 pm"]);
      });

      it("before it, running over its clock-in by a few minutes", async () => {
        const early = { start: START - 4 * HOUR, end: START + 5 * MINUTE };
        await open("ta-1", START);
        await send(SENT);
        await add("ta-other", early, ADDED);
        await remove("ta-1", ADDED + MINUTE);
        await h.tick(ADDED + GRACE);
        expect(reminders()).toEqual(["Shift: Tue 6 Oct, 5:00 am – 9:05 am"]);
      });
    });

    it("keeps the new one's own check when the delete is older than the open one's last edit, so ignored", async () => {
      await open("ta-1", START);
      await send(SENT);
      await add("ta-2", right, ADDED);
      await h.webhook({ ...timeActivity({ eventType: "admin_edit", userId: JORDAN.userId, id: "ta-1", start: START }), eventTimestamp: ADDED + HOUR });
      await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: ADDED }), { at: ADDED + HOUR + MINUTE });
      await h.tick(ADDED + HOUR + 2 * MINUTE);
      expect(h.ct.dms).toHaveLength(1);
    });

    it.each([
      ["ta-2a", "ta-2b"],
      ["ta-2b", "ta-2a"],
    ])("counts it when the new one has a break, %s added first", async (first, second) => {
      const lunch = { start: START + 1.5 * HOUR, end: START + 2 * HOUR };
      const parts: Record<string, { start: number; end: number }> = {
        "ta-2a": { start: right.start, end: lunch.start },
        "ta-2b": { start: lunch.end, end: right.end },
      };
      await open("ta-1", START);
      await send(SENT);
      await add(first, parts[first]!, ADDED);
      await h.webhook(manualBreak({ eventType: "admin_add", userId: JORDAN.userId, id: "br-1", ...lunch }), { at: ADDED });
      await add(second, parts[second]!, ADDED);
      await remove("ta-1", ADDED + MINUTE);
      await h.tick(right.end + GRACE + MINUTE);
      expect(await messaged()).toEqual([]);
    });

    describe("when it's deleted before the right one is added (#207)", () => {
      const DELETED = END + 4 * MINUTE;
      const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
      const takeLunch = () => h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));

      it.each([
        ["at the end of it", SENT],
        ["at the start of it", START + 10 * MINUTE],
        ["after it", END + 2 * MINUTE],
      ])("counts a form sent %s: no Reminder, no Escalation", async (_, sentAt) => {
        await open("ta-1", START);
        await send(sentAt);
        await remove("ta-1", DELETED);
        await add("ta-2", right, ADDED);
        await h.tick(right.end + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });

      it("counts it when both are handled at the same moment", async () => {
        await open("ta-1", START);
        await send(SENT);
        h.beforeRecord = async () => void (await remove("ta-1", DELETED));
        await add("ta-2", right, ADDED);
        await h.tick(right.end + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });

      it("counts it after the new one's Reminder, when Connecteam re-sends an add that failed halfway", async () => {
        await open("ta-1", START);
        await send(SENT);
        h.beforeRecord = async () => {
          await remove("ta-1", DELETED);
          h.failSql = /unfinished_start_at/;
        };
        await add("ta-2", right, ADDED).catch(() => {});
        await h.tick(right.end + GRACE);
        h.failSql = null;
        await add("ta-2", right, END + HOUR);
        expect(await messaged()).toEqual([["Reminder", "Shift: Tue 6 Oct, 9:05 am – 5:00 pm"]]);
      });

      describe("and is the part after a break", () => {
        const afternoon = { start: lunch.end + 5 * MINUTE, end: right.end };

        beforeEach(async () => {
          await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
          await takeLunch();
          await open("ta-pm", lunch.end);
          await send(SENT);
        });

        it("counts it for the new part", async () => {
          await remove("ta-pm", DELETED);
          await add("ta-2", afternoon, ADDED);
          await h.tick(right.end + GRACE + MINUTE);
          expect(await messaged()).toEqual([]);
        });

        it.each([
          ["ta-am", "ta-pm"],
          ["ta-pm", "ta-am"],
        ])("counts it when one record replaces both parts, %s deleted first", async (first, second) => {
          await remove(first, DELETED);
          await remove(second, DELETED + MINUTE);
          await add("ta-2", right, ADDED);
          await h.tick(right.end + GRACE + MINUTE);
          expect(await messaged()).toEqual([]);
        });

        it("counts it when both parts are deleted, then added again corrected", async () => {
          await remove("ta-am", DELETED);
          await remove("ta-pm", DELETED);
          await add("ta-2", { start: START + 5 * MINUTE, end: lunch.start - 5 * MINUTE }, ADDED);
          await add("ta-3", afternoon, ADDED);
          await h.tick(right.end + GRACE + MINUTE);
          expect(await messaged()).toEqual([]);
        });
      });

      it.each([
        ["first part, break, second part", ["ta-2a", "br-1", "ta-2b"]],
        ["second part, break, first part", ["ta-2b", "br-1", "ta-2a"]],
        ["both parts, then the break", ["ta-2b", "ta-2a", "br-1"]],
      ])("counts it when the new one has a break: %s", async (_, order) => {
        await open("ta-1", START);
        await send(SENT);
        await remove("ta-1", DELETED);
        for (const id of order) {
          if (id === "br-1") await takeLunch();
          else await add(id, id === "ta-2a" ? { start: right.start, end: lunch.start } : { start: lunch.end, end: right.end }, ADDED);
        }
        await h.tick(right.end + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });

      it("counts it once the break joins a new one whose parts are each too short to tell", async () => {
        await open("ta-1", START);
        await send(SENT);
        await remove("ta-1", DELETED);
        const rest = { start: START + 80 * MINUTE, end: START + 95 * MINUTE };
        await add("ta-2a", { start: START + 50 * MINUTE, end: rest.start }, ADDED);
        await add("ta-2b", { start: rest.end, end: START + 3 * HOUR }, ADDED);
        await h.webhook(manualBreak({ eventType: "admin_add", userId: JORDAN.userId, id: "br-2", ...rest }), { at: ADDED });
        await h.tick(ADDED + GRACE);
        expect(await messaged()).toEqual([]);
      });

      it("closes the Reminder Task of a new one already reminded", async () => {
        h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
        h.ct.addUser(JORDAN).addUser(ADMIN).addForm(FORM_ID, "Daily Safety Checklist");
        await open("ta-1", START);
        await send(SENT);
        await remove("ta-1", DELETED);
        // Too short to be the replacement, until an Admin corrects its end.
        await add("ta-2", { start: START + 50 * MINUTE, end: START + 80 * MINUTE }, ADDED);
        await h.tick(ADDED + GRACE);
        expect([...h.ct.tasks.values()].map((t) => t.status)).not.toContain("completed");
        await h.webhook({ ...event("admin_edit", { id: "ta-2", start: START + 50 * MINUTE, end: END }), eventTimestamp: END + HOUR });
        await h.tick(END + HOUR + MINUTE);
        expect([...h.ct.tasks.values()].map((t) => t.status)).toEqual(["completed"]);
      });

      it("moves on again when the new one is deleted and replaced too", async () => {
        await open("ta-1", START);
        await send(SENT);
        await remove("ta-1", DELETED);
        await add("ta-2", right, ADDED);
        await remove("ta-2", ADDED + MINUTE);
        await add("ta-3", { start: START - 5 * MINUTE, end: END }, ADDED + 2 * MINUTE);
        await h.tick(END + GRACE + MINUTE);
        expect(await messaged()).toEqual([]);
      });

      describe("leaves the form alone for a different Shift", () => {
        it.each([
          ["later that day", evening, "Shift: Tue 6 Oct, 6:02 pm – 10:02 pm", SENT],
          ["later that day, with the form sent during it", evening, "Shift: Tue 6 Oct, 6:02 pm – 10:02 pm", evening.end - 5 * MINUTE],
          ["the next day", nextDay, "Shift: Wed 7 Oct, 9:00 am – 5:02 pm", SENT],
          ["the next day, with the form sent during it", nextDay, "Shift: Wed 7 Oct, 9:00 am – 5:02 pm", nextDay.end - 5 * MINUTE],
          ["before it, running over its clock-in by a few minutes", { start: START - 4 * HOUR, end: START + 5 * MINUTE }, "Shift: Tue 6 Oct, 5:00 am – 9:05 am", SENT],
        ])("%s", async (_, times, line, sentAt) => {
          await open("ta-1", START);
          await send(sentAt);
          const deletedAt = Math.max(DELETED, sentAt + MINUTE);
          await remove("ta-1", deletedAt);
          await add("ta-other", times, Math.max(deletedAt, times.end) + MINUTE);
          await h.tick(Math.max(deletedAt, times.end) + GRACE + 2 * MINUTE);
          expect(reminders()).toEqual([line]);
        });

        it("clocked in to and out of that evening", async () => {
          await open("ta-1", START);
          await send(SENT);
          await remove("ta-1", DELETED);
          await open("ta-other", evening.start);
          await h.webhook(event("clock_out", { id: "ta-other", ...evening }));
          await h.tick(evening.end + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 6:02 pm – 10:02 pm"]);
        });

        it.each([
          ["a corrected clock-in", START + 5 * MINUTE],
          ["the same clock-in", START],
        ])("added before the right one, which has %s", async (_, start) => {
          await open("ta-1", START);
          await send(SENT);
          await remove("ta-1", DELETED);
          await add("ta-other", { start: START + 3.5 * HOUR, end: END }, ADDED);
          await add("ta-2", { start, end: START + 3 * HOUR }, ADDED + MINUTE);
          await h.tick(ADDED + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 12:30 pm – 5:02 pm"]);
        });

        it("that afternoon and evening, longer than the time since the open one's clock-in", async () => {
          const late = { start: START + 5 * HOUR, end: START + 13 * HOUR };
          await open("ta-1", START);
          await send(END + 28 * MINUTE);
          await remove("ta-1", END + 38 * MINUTE);
          await add("ta-other", late, late.end + MINUTE);
          await h.tick(late.end + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 2:00 pm – 10:00 pm"]);
        });

        it("added after the right one, which took it", async () => {
          await open("ta-1", START);
          await send(SENT);
          await remove("ta-1", DELETED);
          await add("ta-2", { start: START + 5 * MINUTE, end: START + 105 * MINUTE }, ADDED);
          await add("ta-other", { start: START + 2 * HOUR, end: END }, ADDED);
          await h.tick(ADDED + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 11:00 am – 5:02 pm"]);
        });

        it.each(["still there", "deleted too"])("when the right one had the same clock-in, so is in the old Shift, and is %s", async (fate) => {
          await open("ta-1", START);
          await send(SENT);
          await remove("ta-1", DELETED);
          await add("ta-2", { start: START, end: END }, ADDED);
          if (fate === "deleted too") await remove("ta-2", ADDED + MINUTE);
          const other = { start: START + 4.5 * HOUR, end: START + 13 * HOUR };
          await add("ta-other", other, other.end + MINUTE);
          await h.tick(other.end + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 1:30 pm – 10:00 pm"]);
        });

        it("when the form was sent after the delete, for the part before", async () => {
          await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
          await takeLunch();
          await open("ta-pm", lunch.end);
          await remove("ta-pm", lunch.end + 2 * MINUTE);
          await open("ta-other", lunch.end + 10 * MINUTE);
          await send(lunch.end + 15 * MINUTE);
          await h.webhook(event("clock_out", { id: "ta-other", start: lunch.end + 10 * MINUTE, end: END }));
          await h.tick(END + GRACE);
          expect(reminders()).toEqual(["Shift: Tue 6 Oct, 12:40 pm – 5:02 pm"]);
        });
      });

      it("keeps the form when the delete is older than the open one's last edit, so ignored", async () => {
        await open("ta-1", START);
        await send(SENT);
        await h.webhook({ ...timeActivity({ eventType: "admin_edit", userId: JORDAN.userId, id: "ta-1", start: START }), eventTimestamp: ADDED + HOUR });
        await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: DELETED }), { at: ADDED + HOUR });
        await add("ta-2", right, ADDED + HOUR);
        await h.tick(ADDED + HOUR + MINUTE);
        expect(h.ct.dms).toHaveLength(1);
      });
    });

    describe("as the part after a break, with the form sent before that part (#208)", () => {
      const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
      const afternoon = { start: lunch.end + 5 * MINUTE, end: right.end };
      /** By now every Shift that day has had its check, but the evening's. */
      const CHECKED = ADDED + 6 * MINUTE + GRACE;
      const startLunch = () => h.webhook(manualBreak({ eventType: "clock_in", userId: JORDAN.userId, id: "br-1", start: lunch.start }));
      const endLunch = () => h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));

      /** 9:00 am to 12:00 pm, a break to 12:30 pm, and a clock-in with no clock-out. */
      async function work(sentAt: number) {
        if (sentAt < lunch.start) {
          await open("ta-am", START);
          await send(sentAt);
        }
        await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
        await startLunch();
        if (sentAt >= lunch.start) await send(sentAt);
        await endLunch();
        await open("ta-pm", lunch.end);
      }

      /** Add the new record and delete the old ones, in that order or the other. */
      async function replace(order: string, times: { start: number; end: number }, old = ["ta-pm"], schedulerShiftId?: string) {
        const added = () => h.webhook(event("admin_add", { id: "ta-2", ...times, ...(schedulerShiftId ? { schedulerShiftId } : {}) }), { at: order === "added first" ? at : at + 7 * MINUTE });
        const at = Math.max(ADDED, times.end + MINUTE);
        if (order === "added first") await added();
        for (const id of old) await remove(id, at + 6 * MINUTE);
        if (order === "deleted first") await added();
      }

      const ORDERS = ["added first", "deleted first"];
      const SENT_AT: [string, number][] = [
        ["during the break", lunch.start + 12 * MINUTE],
        ["before the break", START + 20 * MINUTE],
      ];
      const cases = ORDERS.flatMap((order) => SENT_AT.map(([when, sentAt]) => [order, when, sentAt] as const));

      it.each(cases)("%s, sent %s: counts it for the new part", async (order, _, sentAt) => {
        await work(sentAt);
        await replace(order, afternoon);
        await h.tick(CHECKED);
        expect(await messaged()).toEqual([]);
      });

      it.each(
        cases.flatMap(([order, when, sentAt]) => [
          [order, when, "ta-am", "ta-pm", sentAt] as const,
          [order, when, "ta-pm", "ta-am", sentAt] as const,
        ]),
      )("%s, sent %s: counts it for one record that replaces both parts, %s deleted before %s", async (order, _, first, second, sentAt) => {
        await work(sentAt);
        await replace(order, right, [first, second]);
        await h.tick(CHECKED);
        expect(await messaged()).toEqual([]);
      });

      it.each(ORDERS)("%s: counts it for a new part that begins exactly an hour later", async (order) => {
        await work(lunch.start + 12 * MINUTE);
        await replace(order, { start: lunch.end + HOUR, end: END });
        await h.tick(CHECKED);
        expect(await messaged()).toEqual([]);
      });

      describe("with Scheduled Shifts", () => {
        const SCHEDULED = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
        const OTHER = "6a4765acf53a91b0ea084fb4:11112f68-51e8-4e4e-a8c8-cd4ac8918446";
        const next = { start: lunch.end + 45 * MINUTE, end: END };

        it.each(
          ORDERS.flatMap((order) => [
            [order, "another", OTHER, ["Shift: Tue 6 Oct, 1:15 pm – 5:02 pm"]] as const,
            [order, "the same", SCHEDULED, []] as const,
            [order, "no", undefined, []] as const,
          ]),
        )("%s: a new record within the hour, linked to %s Scheduled Shift", async (order, _, schedulerShiftId, expected) => {
          h.ct.addScheduler(10);
          h.ct.addScheduledShift({ schedulerId: 10, id: SCHEDULED, start: START, end: lunch.start, userId: JORDAN.userId });
          h.ct.addScheduledShift({ schedulerId: 10, id: OTHER, ...next, userId: JORDAN.userId });
          await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start, schedulerShiftId: SCHEDULED }));
          await startLunch();
          await send(lunch.start + 12 * MINUTE);
          await endLunch();
          await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-pm", start: lunch.end, schedulerShiftId: SCHEDULED }));
          await replace(order, next, ["ta-pm"], schedulerShiftId);
          await h.tick(CHECKED);
          expect(reminders()).toEqual(expected);
        });
      });

      it("counts it after the new part's Reminder: no Escalation", async () => {
        await work(lunch.start + 12 * MINUTE);
        await add("ta-2", afternoon, ADDED);
        await h.tick(afternoon.end + GRACE);
        await remove("ta-pm", END + HOUR);
        expect(await messaged()).toEqual([["Reminder", "Shift: Tue 6 Oct, 12:35 pm – 5:00 pm"]]);
      });

      it.each(ORDERS)("%s: counts it when the form arrived before the break did", async (order) => {
        await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
        await send(lunch.start + MINUTE);
        await startLunch();
        await endLunch();
        await open("ta-pm", lunch.end);
        await replace(order, afternoon);
        await h.tick(CHECKED);
        expect(await messaged()).toEqual([]);
      });

      const later = { start: lunch.end + 61 * MINUTE, end: END };
      it.each(
        cases.flatMap(([order, when, sentAt]) => [
          [order, when, "just over an hour later", sentAt, later, "Shift: Tue 6 Oct, 1:31 pm – 5:02 pm"] as const,
          [order, when, "that evening", sentAt, evening, "Shift: Tue 6 Oct, 6:02 pm – 10:02 pm"] as const,
          [order, when, "the next day", sentAt, nextDay, "Shift: Wed 7 Oct, 9:00 am – 5:02 pm"] as const,
        ]),
      )("%s, sent %s: a different Shift %s still gets its own Reminder", async (order, _, __, sentAt, times, line) => {
        await work(sentAt);
        await replace(order, times);
        await h.tick(Math.max(CHECKED, times.end + 6 * MINUTE + GRACE));
        expect(reminders()).toEqual([line]);
      });

      it.each(["first", "last"])("only the right record takes it, with a different Shift there too and the delete %s", async (when) => {
        await work(lunch.start + 12 * MINUTE);
        if (when === "first") await remove("ta-pm", ADDED);
        await add("ta-other", later, ADDED + MINUTE);
        await add("ta-2", { start: afternoon.start, end: lunch.end + 55 * MINUTE }, ADDED + 2 * MINUTE);
        if (when === "last") await remove("ta-pm", ADDED + 3 * MINUTE);
        await h.tick(CHECKED);
        expect(reminders()).toEqual(["Shift: Tue 6 Oct, 1:31 pm – 5:02 pm"]);
      });
    });

    it("moves on again when the new one is replaced too", async () => {
      await open("ta-1", START);
      await send(SENT);
      await add("ta-2", right, ADDED);
      await remove("ta-1", ADDED + MINUTE);
      await add("ta-3", { start: START - 5 * MINUTE, end: END }, ADDED + 2 * MINUTE);
      await remove("ta-2", ADDED + 3 * MINUTE);
      await h.tick(END + GRACE + MINUTE);
      expect(await messaged()).toEqual([]);
    });
  });

  describe("already reminded itself when the old one is deleted (#187)", () => {
    const later = { start: START + 5 * MINUTE, end: END + 10 * MINUTE };
    const DELETED = END + HOUR;
    const escalations = () => h.ct.dms.filter((d) => d.userId === ADMIN.userId).map((d) => d.text.match(/Shift: .*/)?.[0]);

    beforeEach(() => {
      h.ct.addUser(ADMIN);
    });

    /** Add ta-2 during ta-1's Grace Period, credit a form to ta-1, and let ta-2's Reminder go out. */
    async function remindedReplacement(times = later) {
      await h.webhook(event("clock_out"));
      await add("ta-2", times, END + 15 * MINUTE);
      await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
      await h.tick(END + GRACE);
      await h.tick(times.end + GRACE);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
    }

    it("takes the form credited to the old one: no Escalation", async () => {
      await remindedReplacement();
      await remove("ta-1", DELETED);
      await h.tick(DELETED + MINUTE);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual([]);
    });

    it("closes its Reminder Task with that form", async () => {
      h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
      h.ct.addUser(JORDAN).addUser(ADMIN).addForm(FORM_ID, "Daily Safety Checklist");
      await remindedReplacement();
      await remove("ta-1", DELETED);
      await h.tick(DELETED + MINUTE);
      expect([...h.ct.tasks.values()].map((t) => t.status)).toEqual(["completed"]);
    });

    it("with no form sent, still gets one Escalation", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.tick(END + GRACE);
      await h.tick(later.end + GRACE);
      await remove("ta-1", DELETED);
      await h.tick(NEXT_MORNING);
      await h.tick(NEXT_MORNING + HOUR);
      expect(escalations()).toHaveLength(1);
    });

    it.each([
      ["overlapping it by a few minutes", { start: END - 5 * MINUTE, end: END + 2 * HOUR }, "Shift: Tue 6 Oct, 4:57 pm – 7:02 pm"],
      ["after it", { start: END + 5 * MINUTE, end: END + 2 * HOUR }, "Shift: Tue 6 Oct, 5:07 pm – 7:02 pm"],
    ])("a different Shift the same day, %s, doesn't take the form", async (_, times, line) => {
      await remindedReplacement(times);
      await remove("ta-1", times.end + HOUR);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual([line]);
    });

    it("a different Shift with a break, whose short first part falls within the old one, doesn't take the form", async () => {
      const supper = { start: END + 3 * MINUTE, end: END + 33 * MINUTE };
      const end = END + 5 * HOUR;
      await h.webhook(event("clock_out"));
      await h.webhook(event("clock_out", { id: "ta-eve-1", start: END - 5 * MINUTE, end: supper.start }));
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...supper }));
      await h.webhook(formSubmission(submitted(END + 10 * MINUTE)));
      await h.webhook(event("clock_out", { id: "ta-eve-2", start: supper.end, end }));
      await h.tick(end + GRACE);
      await remove("ta-1", end + HOUR);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual(["Shift: Tue 6 Oct, 4:57 pm – 10:02 pm"]);
    });

    it("a different Shift reminded while still clocked in doesn't take the form", async () => {
      const evening = { start: END - 4 * MINUTE, end: END + 2 * HOUR };
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, ...evening, userId: JORDAN.userId });
      await h.webhook(event("clock_out"));
      await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-evening", start: evening.start, schedulerShiftId }));
      await h.webhook(formSubmission(submitted(END + 10 * MINUTE)));
      await h.tick(END + GRACE);
      await h.tick(evening.end);
      await h.tick(evening.end + GRACE);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
      await remove("ta-1", evening.end + HOUR);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toHaveLength(1);
    });

    it("a different Shift, in hours the old one no longer covers since an edit, doesn't take the form", async () => {
      const morning = { start: START - 5 * MINUTE, end: START + 3 * HOUR };
      await h.webhook(event("clock_out"));
      await add("ta-morning", morning, END + MINUTE);
      await h.webhook(formSubmission(submitted(END + 5 * MINUTE)));
      await h.tick(END + GRACE);
      await h.webhook({ ...event("admin_edit", { start: START + 4 * HOUR }), eventTimestamp: DELETED });
      await remove("ta-1", DELETED + MINUTE);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual(["Shift: Tue 6 Oct, 8:55 am – 12:00 pm"]);
    });

    it("keeps its Escalation when the delete is older than the old one's last edit, so ignored", async () => {
      await remindedReplacement();
      await h.webhook({ ...event("admin_edit"), eventTimestamp: DELETED });
      await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: DELETED - MINUTE }), { at: DELETED + MINUTE });
      await h.tick(NEXT_MORNING);
      expect(escalations()).toHaveLength(1);
    });

    it.each([
      ["ta-am", "ta-pm"],
      ["ta-pm", "ta-am"],
    ])("takes the form of two parts around a break, %s deleted first", async (first, second) => {
      const lunch = { start: START + 3.5 * HOUR, end: START + 4.5 * HOUR };
      await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
      await h.webhook(event("clock_out", { id: "ta-pm", start: lunch.end, end: END }));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
      await h.tick(later.end + GRACE);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
      await remove(first, DELETED);
      await remove(second, DELETED);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual([]);
    });

    it("doesn't take the form of a Shift that still has a part left", async () => {
      const lunch = { start: START + 3.5 * HOUR, end: START + 4.5 * HOUR };
      await h.webhook(event("clock_out", { id: "ta-am", start: START, end: lunch.start }));
      await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-1", ...lunch }));
      await h.webhook(event("clock_out", { id: "ta-pm", start: lunch.end, end: END }));
      await add("ta-2", { start: later.start, end: lunch.start - 10 * MINUTE }, END + 5 * MINUTE);
      await h.webhook(formSubmission(submitted(START + MINUTE)));
      await h.tick(END + GRACE);
      await remove("ta-am", DELETED);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual(["Shift: Tue 6 Oct, 9:05 am – 12:20 pm"]);
    });

    it("a different Shift, in hours the old one no longer covers since it was replaced once already, doesn't take the form", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-morning", { start: START - 5 * MINUTE, end: START + 3 * HOUR }, END + MINUTE);
      await h.webhook(formSubmission(submitted(END + 5 * MINUTE)));
      await h.tick(END + GRACE);
      await add("ta-2", { start: START + 4 * HOUR, end: END + 10 * MINUTE }, DELETED);
      await remove("ta-1", DELETED + MINUTE);
      await remove("ta-2", DELETED + 2 * MINUTE);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual(["Shift: Tue 6 Oct, 8:55 am – 12:00 pm"]);
    });

    it("takes the form of one treated as ending at its planned end, never clocked out of", async () => {
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: START, end: END, userId: JORDAN.userId });
      await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-1", start: START, schedulerShiftId }));
      await h.tick(START + MINUTE);
      await h.tick(END);
      await add("ta-2", later, END + 15 * MINUTE);
      await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
      await h.tick(later.end + GRACE);
      expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
      await remove("ta-1", DELETED);
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual([]);
    });

    describe("with a manual break at its end (#198)", () => {
      const schedulerShiftId = "6a4765acf53a91b0ea084fb4:74692f68-51e8-4e4e-a8c8-cd4ac8918446";
      const breakEvent = (eventType: string, start: number, end?: number) =>
        h.webhook(manualBreak({ eventType, userId: JORDAN.userId, id: "br-1", start, ...(end !== undefined ? { end } : {}) }));

      /** Credit a form to ta-1, and remind ta-2 at its planned end, while it's on a break. */
      async function remindedOnBreak(times: { start: number; end: number }, plannedEnd: number) {
        h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: times.start, end: plannedEnd, userId: JORDAN.userId });
        await h.webhook(event("clock_out"));
        await h.webhook(event("clock_out", { id: "ta-2", ...times, schedulerShiftId }));
        await breakEvent("clock_in", times.end);
        await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
        await h.tick(END + GRACE);
        await h.tick(plannedEnd + MINUTE);
        await h.tick(plannedEnd + MINUTE + GRACE);
        expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
      }

      it("takes the form when reminded on that break, still open", async () => {
        await remindedOnBreak(later, later.end + 5 * MINUTE);
        await remove("ta-1", DELETED);
        await h.tick(NEXT_MORNING);
        expect(escalations()).toEqual([]);
      });

      it.each([
        ["soon after", 40 * MINUTE],
        ["10 hours later", 10 * HOUR],
      ])("takes the form when reminded on that break, ended %s", async (_, length) => {
        await remindedOnBreak(later, later.end + 5 * MINUTE);
        await breakEvent("clock_out", later.end, later.end + length);
        await remove("ta-1", later.end + length + MINUTE);
        await h.tick(NEXT_MORNING);
        expect(escalations()).toEqual([]);
      });

      it("a different Shift reminded on that break, still open, doesn't take the form", async () => {
        await remindedOnBreak({ start: END - 5 * MINUTE, end: END + 3 * MINUTE }, END + 2 * HOUR);
        await remove("ta-1", END + 3 * HOUR);
        await h.tick(NEXT_MORNING);
        expect(escalations()).toHaveLength(1);
      });

      it("takes the form when that break arrives after its Reminder", async () => {
        await remindedReplacement();
        await breakEvent("clock_in", later.end);
        await remove("ta-1", DELETED);
        await h.tick(NEXT_MORNING);
        expect(escalations()).toEqual([]);
      });

      it("a different Shift that ran past its planned end into that break doesn't take the form", async () => {
        const evening = { start: END - HOUR, end: END + 3 * HOUR };
        h.ct.addScheduler(10).addScheduledShift({ schedulerId: 10, id: schedulerShiftId, start: evening.start, end: END, userId: JORDAN.userId });
        await h.webhook(event("clock_out"));
        await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-2", start: evening.start, schedulerShiftId }));
        await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
        await h.tick(END + MINUTE);
        await h.tick(END + MINUTE + GRACE);
        expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
        await h.webhook(event("clock_out", { id: "ta-2", ...evening }));
        await breakEvent("clock_in", evening.end);
        await remove("ta-1", evening.end + 10 * MINUTE);
        await h.tick(NEXT_MORNING);
        expect(escalations()).toHaveLength(1);
      });

      it("takes the form of a part never clocked out of, though on a later break", async () => {
        const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
        const tea = { start: START + 6 * HOUR, end: START + 6.5 * HOUR };
        await h.webhook(event("clock_out", { id: "ta-am", end: lunch.start }));
        await h.webhook(manualBreak({ eventType: "clock_out", userId: JORDAN.userId, id: "br-lunch", ...lunch }));
        await h.webhook(timeActivity({ eventType: "clock_in", userId: JORDAN.userId, id: "ta-open", start: lunch.end }));
        await h.webhook(formSubmission(submitted(START + 4 * HOUR)));
        await add("ta-pm", { start: lunch.end + 5 * MINUTE, end: tea.start }, tea.start + MINUTE);
        await breakEvent("clock_in", tea.start);
        await remove("ta-open", tea.start + 5 * MINUTE);
        await breakEvent("clock_out", tea.start, tea.end);
        await h.webhook(event("clock_out", { id: "ta-pm-2", start: tea.end, end: END }));
        await h.tick(END + GRACE);
        await h.tick(NEXT_MORNING);
        expect(h.ct.dms).toEqual([]);
      });

      it.each([
        ["", 0],
        [", its start corrected since", 5 * MINUTE],
      ])("takes the form of an old one on the same break%s", async (_, earlierBy) => {
        const lunch = { start: START + 3 * HOUR, end: START + 3.5 * HOUR };
        await h.webhook(event("clock_out", { end: lunch.start }));
        await breakEvent("clock_in", lunch.start);
        const start = lunch.start - earlierBy;
        await h.webhook({ ...manualBreak({ eventType: "admin_edit", userId: JORDAN.userId, id: "br-1", start }), eventTimestamp: lunch.start + 4 * MINUTE });
        await add("ta-2", { start: later.start, end: start }, lunch.start + 5 * MINUTE);
        await h.webhook(formSubmission(submitted(lunch.start + 6 * MINUTE)));
        await remove("ta-1", lunch.start + 7 * MINUTE);
        await breakEvent("clock_out", start, lunch.end);
        await h.webhook(event("clock_out", { id: "ta-3", start: lunch.end, end: END }));
        await h.tick(END + GRACE);
        await h.tick(NEXT_MORNING);
        expect(h.ct.dms).toEqual([]);
      });
    });

    it("counts the form once: sent again, it doesn't close another Missed Form", async () => {
      const evening = { start: END + 2 * HOUR, end: END + 3 * HOUR };
      await remindedReplacement();
      await remove("ta-1", DELETED);
      await add("ta-evening", evening, evening.end);
      await h.tick(evening.end + GRACE);
      await h.webhook(formSubmission(submitted(END + 20 * MINUTE)), { at: evening.end + HOUR });
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual(["Shift: Tue 6 Oct, 7:02 pm – 8:02 pm"]);
    });

    it("isn't reminded or escalated when the delete arrives while its Reminder is being sent", async () => {
      await h.webhook(event("clock_out"));
      await add("ta-2", later, END + 15 * MINUTE);
      await h.webhook(formSubmission(submitted(END + 20 * MINUTE)));
      const stall = h.ct.stallNext("POST", "/chat/");
      const check = h.tick(later.end + GRACE);
      await stall.reached;
      await remove("ta-1", later.end + GRACE);
      stall.release(null);
      await check;
      await h.tick(NEXT_MORNING);
      expect(escalations()).toEqual([]);
    });
  });
});

describe("a deleted Shift", () => {
  it.each(["admin_delete", "admin_approved_delete_request", "auto_approved_delete_request"])(
    "%s cancels its pending steps",
    async (eventType) => {
      await h.webhook(event("clock_out"));
      expect((await h.webhook(deletion({ eventType, userId: JORDAN.userId, id: "ta-1", at: END + MINUTE }))).status).toBe(
        200,
      );
      await h.tick(END + GRACE);
      await h.tick(END + 2 * HOUR);
      expect(h.ct.calls).toEqual([]);
    },
  );

  it("deleted while still open is never checked once its clock-out time passes", async () => {
    await h.webhook(clockIn());
    await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-1", at: START + HOUR }));
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("deleting a record never seen is accepted and changes nothing", async () => {
    await h.webhook(event("clock_out"));
    expect((await h.webhook(deletion({ userId: JORDAN.userId, id: "ta-unknown", at: END }))).status).toBe(200);
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("a delete with no record id is refused", async () => {
    const { timeActivityId: _id, ...bare } = deletion({ userId: JORDAN.userId, id: "ta-1", at: END });
    expect((await h.webhook(bare)).status).toBe(400);
  });
});

describe("a delivery older than its record's delete, arriving after it (#151)", () => {
  const DELETED = END + 5 * MINUTE;
  const deleted = (at = DELETED) => deletion({ userId: JORDAN.userId, id: "ta-1", at });

  it("doesn't bring the Shift back: no check, no Reminder", async () => {
    await h.webhook(clockIn());
    await h.webhook(deleted());
    expect((await h.webhook(event("clock_out"), { at: DELETED + MINUTE })).status).toBe(200);
    await h.tick(END + GRACE);
    await h.tick(END + 5 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });

  it("sends no Escalation and deletes the Reminder Task, when the Reminder had already gone out", async () => {
    h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
    h.ct.addUser(JORDAN).addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
    h.ct.addForm(FORM_ID, "Daily Safety Checklist");
    await h.webhook(event("clock_out"));
    await h.tick(END + GRACE);
    await h.tick(END + GRACE + MINUTE);
    expect(h.ct.tasks.size).toBe(1);

    // An edit made before the delete, whose first delivery failed.
    await h.webhook(deleted(END + HOUR));
    const edit = { ...event("admin_edit", { end: END + MINUTE }), eventTimestamp: END + HOUR - MINUTE };
    await h.webhook(edit, { at: END + HOUR + MINUTE });
    await h.tick(END + HOUR + 2 * MINUTE);
    await h.tick(END + 5 * HOUR);
    expect(h.ct.tasks.size).toBe(0);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
  });

  it("doesn't record a Shift never seen before the delete", async () => {
    await h.webhook(deleted());
    await h.webhook(clockIn(), { at: DELETED + MINUTE });
    await h.webhook(event("clock_out"), { at: DELETED + MINUTE });
    await h.tick(END + GRACE);
    await h.tick(END + 5 * HOUR);
    expect(h.ct.calls).toEqual([]);
  });

  it("leaves no Shift behind to take a submission", async () => {
    await h.webhook(deleted());
    await h.webhook(clockIn(), { at: DELETED + MINUTE });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await h.webhook(formSubmission({ formSubmissionId: "s-1", formId: FORM_ID, submittingUserId: JORDAN.userId, submissionTimestamp: DELETED + HOUR }));
    const line = JSON.parse(String(log.mock.calls.at(-1)![0])) as Record<string, unknown>;
    log.mockRestore();
    expect(line).toMatchObject({ eventType: "form_submission", creditedTo: null });
  });

  it("handled at the same moment as the delete, doesn't leave the Shift behind", async () => {
    h.beforeDelete = async () => {
      await h.webhook(event("clock_out"), { at: DELETED });
    };
    await h.webhook(deleted());
    expect(h.beforeDelete).toBeNull();
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("is ignored after two deletes that arrived newest first", async () => {
    await h.webhook(deleted());
    await h.webhook(deleted(END - MINUTE), { at: DELETED + MINUTE });
    await h.webhook(event("clock_out"), { at: DELETED + 2 * MINUTE });
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("still counts when it's newer than the delete", async () => {
    await h.webhook(clockIn());
    await h.webhook(deleted());
    await h.webhook({ ...event("admin_edit"), eventTimestamp: DELETED + MINUTE });
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it("doesn't stop a geofence approval's new record mapping back to the Shift", async () => {
    await h.webhook(clockIn());
    await h.webhook(deleted());
    await h.webhook(event("admin_approved_clock_out_outside_geo_fence_request", { id: "ta-2" }), { at: DELETED });
    // The original's own late delivery changes nothing.
    await h.webhook({ ...event("clock_out", { end: END + HOUR }), eventTimestamp: END }, { at: DELETED + MINUTE });
    await h.tick(END + GRACE);
    await h.tick(END + HOUR + GRACE);
    expect(checks().map((c) => c.query.submittingEndTime)).toEqual([String(END + GRACE)]);
    expect(h.ct.dms).toHaveLength(1);
  });
});

describe("a delete older than its record's latest edit, arriving after it (#155)", () => {
  const EDITED = END + 10 * MINUTE;
  const edited = () => ({ ...event("admin_edit"), eventTimestamp: EDITED });
  const deleted = (at: number) => deletion({ userId: JORDAN.userId, id: "ta-1", at });

  it("is ignored: the Shift keeps its Reminder", async () => {
    await h.webhook(edited());
    expect((await h.webhook(deleted(EDITED - MINUTE), { at: EDITED + MINUTE })).status).toBe(200);
    await h.tick(END + GRACE);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId]);
  });

  it("keeps the Escalation and the Reminder Task, when the Reminder had already gone out", async () => {
    h = harness({ REMINDER_TASK_ENABLED: "true", TASK_BOARD_ID: "board-7" });
    h.ct.addUser(JORDAN).addUser({ userId: 20, firstName: "Ari", lastName: "Admin", userType: "manager" });
    h.ct.addForm(FORM_ID, "Daily Safety Checklist");
    await h.webhook(edited());
    await h.tick(END + GRACE);
    await h.tick(END + GRACE + MINUTE);
    await h.webhook(deleted(EDITED - MINUTE), { at: END + HOUR });
    await h.tick(END + HOUR + MINUTE);
    await h.tick(END + 5 * HOUR);
    expect(h.ct.tasks.size).toBe(1);
    expect(h.ct.dms.map((d) => d.userId)).toEqual([JORDAN.userId, 20]);
  });

  it("is ignored when the edit is handled at the same moment", async () => {
    await h.webhook(event("clock_out"));
    h.beforeDelete = async () => {
      await h.webhook(edited());
    };
    await h.webhook(deleted(EDITED - MINUTE));
    expect(h.beforeDelete).toBeNull();
    await h.tick(END + GRACE);
    expect(h.ct.dms).toHaveLength(1);
  });

  it.each([
    ["newer than the edit", EDITED + MINUTE],
    ["stamped the same second as the edit", EDITED],
  ])("still removes the Shift when it's %s", async (_, at) => {
    await h.webhook(edited());
    await h.webhook(deleted(at));
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });

  it("still removes the Shift when it carries no event time to compare", async () => {
    await h.webhook(edited());
    const { eventTimestamp: _at, ...unstamped } = deleted(EDITED);
    await h.webhook(unstamped, { at: EDITED + MINUTE });
    await h.tick(END + GRACE);
    expect(h.ct.calls).toEqual([]);
  });
});
