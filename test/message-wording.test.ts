import { describe, it, expect } from "vitest";
import { reminderShiftEnded, reminderStillOpen, type ReminderInput } from "../src/messages/reminder.js";
import { formatDuration, formatShift, MAX_MESSAGE } from "../src/messages/format.js";
import { reminderTaskDescription, reminderTaskTitle, tickDm, type ReminderTaskInput } from "../src/messages/reminderTask.js";

// Tue 20 Oct 2026, 9:00 am to 5:02 pm in Sydney (AEDT, UTC+11).
const SYD_9AM = Date.UTC(2026, 9, 19, 22, 0) / 1000;
const SYD_502PM = Date.UTC(2026, 9, 20, 6, 2) / 1000;

const sample: ReminderInput = {
  firstName: "Jordan",
  shift: { startSeconds: SYD_9AM, endSeconds: SYD_502PM, timeZone: "Australia/Sydney" },
  deploymentZone: "Australia/Sydney",
  formName: "Daily Safety Checklist",
  whereToFind: "the Forms tab in the Connecteam app",
  escalationDelayMinutes: 240,
};

const long = (n: number) => "W".repeat(n);

describe("MAX_MESSAGE", () => {
  // The wording tests below measure against it, so it must stay the Spec's 500.
  it("is 500 characters", () => expect(MAX_MESSAGE).toBe(500));
});

describe("Reminder (Shift ended)", () => {
  it("reads as the variant D wording", () => {
    expect(reminderShiftEnded(sample)).toBe(
      "Hi Jordan 👋\n\n" +
        "We haven't received your form for this shift yet.\n\n" +
        "Shift: Tue 20 Oct, 9:00 am – 5:02 pm\n" +
        "Form: Daily Safety Checklist\n" +
        "Where: the Forms tab in the Connecteam app\n\n" +
        "Please submit it now. Your manager is notified if it's still missing in 4 hours.",
    );
  });

  it("greets 'there' when the user has no first name", () => {
    expect(reminderShiftEnded({ ...sample, firstName: "" })).toMatch(/^Hi there 👋/);
  });

  it(`stays at or under ${MAX_MESSAGE} characters with long sample names`, () => {
    const text = reminderShiftEnded({
      ...sample,
      firstName: long(200),
      formName: long(400),
      whereToFind: long(400),
      shift: { ...sample.shift, timeZone: "Australia/Perth" },
    });
    expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE);
    // Long names are cut, not the closing sentence that states the escalation delay.
    expect(text).toMatch(/still missing in 4 hours\.$/);
  });
});

describe("Reminder Task", () => {
  const task: ReminderTaskInput = {
    shift: sample.shift,
    deploymentZone: sample.deploymentZone,
    formName: sample.formName,
    whereToFind: sample.whereToFind,
  };

  it("reads as the variant D wording", () => {
    expect(reminderTaskTitle(task)).toBe("Daily Safety Checklist – Tue 20 Oct");
    expect(reminderTaskDescription(task)).toBe(
      "Shift: Tue 20 Oct, 9:00 am – 5:02 pm<br>" +
        "Where: the Forms tab in the Connecteam app<br><br>" +
        "Closes automatically when the form is received. Ticking it does not count as submitting.",
    );
  });

  it("names the Shift's day in the zone it was recorded in, with the short name only when it differs", () => {
    const perth = { ...task, shift: { ...task.shift, timeZone: "Australia/Perth" } };
    expect(reminderTaskTitle(perth)).toBe("Daily Safety Checklist – Tue 20 Oct");
    expect(reminderTaskDescription(perth)).toMatch(/^Shift: Tue 20 Oct, 6:00 am – 2:02 pm \(AWST\)<br>/);
  });

  it("escapes where to find the form in the description, which is HTML, but not the title", () => {
    const marked = { ...task, formName: "Health & Safety <v2>", whereToFind: "Forms > Site & Yard <new>" };
    expect(reminderTaskDescription(marked)).toContain("<br>Where: Forms &gt; Site &amp; Yard &lt;new&gt;<br><br>");
    expect(reminderTaskTitle(marked)).toBe("Health & Safety <v2> – Tue 20 Oct");
  });

  it("cuts long names, keeping the Shift's day and the closing sentence", () => {
    const longer = { ...task, formName: long(400), whereToFind: long(400) };
    expect(reminderTaskTitle(longer)).toMatch(/^W{99}… – Tue 20 Oct$/);
    expect(reminderTaskDescription(longer).length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(reminderTaskDescription(longer)).toMatch(/Ticking it does not count as submitting\.$/);
  });

  it("cuts where to find the form before escaping it, so an entity is never split", () => {
    const longer = { ...task, whereToFind: long(97) + "&<>&<>" };
    expect(reminderTaskDescription(longer)).toContain(`Where: ${long(97)}&amp;&lt;…<br><br>`);
  });
});

describe("tick DM", () => {
  const tick = {
    firstName: sample.firstName,
    shift: sample.shift,
    deploymentZone: sample.deploymentZone,
    formName: sample.formName,
    whereToFind: sample.whereToFind,
  };

  it("reads as the variant D wording", () => {
    expect(tickDm(tick)).toBe(
      "Hi Jordan 👋\n\n" +
        "Thanks for ticking the task, but we haven't received your form yet.\n\n" +
        "Shift: Tue 20 Oct, 9:00 am – 5:02 pm\n" +
        "Form: Daily Safety Checklist\n" +
        "Where: the Forms tab in the Connecteam app\n\n" +
        "Ticking the task doesn't submit the form. The task has been reopened and ticks itself off once your form arrives.",
    );
  });

  it("greets 'there' when the user has no first name", () => {
    expect(tickDm({ ...tick, firstName: "" })).toMatch(/^Hi there 👋/);
  });

  it(`stays at or under ${MAX_MESSAGE} characters with long sample names, keeping the closing sentence`, () => {
    const text = tickDm({
      ...tick,
      firstName: long(200),
      formName: long(400),
      whereToFind: long(400),
      shift: { ...tick.shift, timeZone: "Australia/Perth" },
    });
    expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(text).toMatch(/ticks itself off once your form arrives\.$/);
  });
});

describe("Shift times", () => {
  it("shows the zone's short name only when it differs from the Deployment's zone", () => {
    const perth = { ...sample.shift, timeZone: "Australia/Perth" };
    expect(formatShift(perth, "Australia/Sydney")).toBe("Tue 20 Oct, 6:00 am – 2:02 pm (AWST)");
    expect(formatShift(perth, "Australia/Perth")).toBe("Tue 20 Oct, 6:00 am – 2:02 pm");
  });

  it("keeps the start's day for a Shift that crosses midnight", () => {
    const night = { startSeconds: SYD_502PM, endSeconds: SYD_9AM + 86_400, timeZone: "Australia/Sydney" };
    expect(formatShift(night, "Australia/Sydney")).toBe("Tue 20 Oct, 5:02 pm – 9:00 am");
  });
});

describe("durations", () => {
  it.each([
    [30, "30 minutes"],
    [1, "1 minute"],
    [60, "1 hour"],
    [240, "4 hours"],
    [90, "1 hour 30 minutes"],
  ])("%i minutes reads as %s", (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text);
  });
});

describe("Reminder (still open past the planned end, #24)", () => {
  const open = { ...sample, shift: { ...sample.shift, endSeconds: SYD_9AM + 8 * 60 * 60 } };

  it("reads as the variant D 'still clocked in' wording, with the scheduled end", () => {
    expect(reminderStillOpen({ ...open, onBreak: false })).toBe(
      "Hi Jordan 👋\n\n" +
        "You're still clocked in, and we haven't received your form for this shift yet.\n\n" +
        "Shift: Tue 20 Oct, 9:00 am, scheduled to end 5:00 pm\n" +
        "Form: Daily Safety Checklist\n" +
        "Where: the Forms tab in the Connecteam app\n\n" +
        "1. Clock out if you've finished.\n" +
        "2. Submit the form.\n\n" +
        "Your manager is notified if it's still missing in 4 hours.",
    );
  });

  it("opens and steps differently for a break never ended", () => {
    const text = reminderStillOpen({ ...open, onBreak: true });
    expect(text).toContain("Your break is still running, and we haven't received your form for this shift yet.");
    expect(text).toContain("1. End your break and clock out if you've finished.\n2. Submit the form.");
  });

  it("names the end's day when it's another day, and the zone when it differs", () => {
    const overnight = { ...open, shift: { ...open.shift, endSeconds: SYD_9AM + 20 * 60 * 60 } };
    expect(reminderStillOpen({ ...overnight, onBreak: false })).toContain("Shift: Tue 20 Oct, 9:00 am, scheduled to end Wed 21 Oct, 5:00 am\n");
    const perth = { ...open, shift: { ...open.shift, timeZone: "Australia/Perth" } };
    expect(reminderStillOpen({ ...perth, onBreak: false })).toContain("scheduled to end 2:00 pm (AWST)\n");
  });

  it(`stays at or under ${MAX_MESSAGE} characters with long sample names`, () => {
    for (const onBreak of [false, true]) {
      const text = reminderStillOpen({ ...open, onBreak, firstName: long(200), formName: long(300), whereToFind: long(300) });
      expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE);
    }
  });
});
