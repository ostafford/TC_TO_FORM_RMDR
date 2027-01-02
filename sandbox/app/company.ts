/**
 * The sandbox's made-up company (#179, #184): thirteen people who live through the
 * same day and night. Each entry holds one person's day and every message
 * they should get, so a new story is one new entry. Someone with no `gets`
 * should get nothing. A first name is how the others point at someone, so each
 * is used once.
 *
 * Times are on the wall clock in the sandbox's time zone, such as "5:30 PM",
 * or "7:00 AM tomorrow". They're written out, not worked out from the
 * settings: a changed setting must fail the story. A `shift` is the Shift's
 * times as the message writes them. Its day is always the story's first.
 */
export interface Person {
  userId: number;
  firstName: string;
  lastName: string;
  /** An Admin or the owner. Left out, they're staff. */
  role?: "Admin" | "owner";
  /** They've left: archived in Connecteam. */
  left?: true;
  /** Their direct manager's first name. */
  directManager?: string;
  /** Their Scheduled Shift that day. Their clock-ins are linked to it. */
  scheduled?: { from: string; to: string };
  day?: Does[];
  gets?: Gets[];
}

export type Does =
  | { at: string; does: "clocks in" | "clocks out" | "sends the Compliance Form" }
  /** A manual break. Ending it clocks them in again, as a new record. Its `records` and theirs may not quite meet, as live (#227). */
  | { at: string; does: "starts a break" | "ends the break"; records?: "a second apart" }
  /** For a Shift with no break: only its latest record is deleted. Added back, it has the same times but is a new record. */
  | { at: string; does: "has the Shift deleted by an Admin" | "has the Shift added back by an Admin" }
  /** The pretend Connecteam has it, but the app is never told. */
  | { at: string; does: "sends the Compliance Form, but its webhook never arrives" }
  /** Only said, to help someone reading the story. */
  | { at: string; note: string };

export type Gets =
  | { at: string; message: "Reminder" | "still clocked in Reminder"; shift: string }
  /** One person's Escalation, sent outside Quiet Hours. `about` is their first name. */
  | { at: string; message: "Escalation"; about: string; shift: string }
  /** `naming` has the first name of everyone in it, each with their `shift`. Nobody else may be in it. */
  | { at: string; message: "Escalation Summary"; naming: Record<string, string> };

/** Whose Escalations Quiet Hours hold for Priya and Olive. */
const HELD_FOR_ADMINS = {
  Mia: "9:00 am – 5:00 pm",
  Ella: "9:00 am – 5:00 pm",
  // His Shift ended at its planned end: clocking out after the Reminder doesn't change it.
  Finn: "9:00 am – 5:00 pm",
  Hugo: "9:00 am – 5:00 pm",
};

export const COMPANY: Person[] = [
  {
    userId: 501,
    firstName: "Mia",
    lastName: "Example",
    directManager: "Sam",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "9:30 PM", note: "Mia's Escalation is due, but Quiet Hours hold it" },
    ],
    gets: [{ at: "5:30 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }],
  },
  {
    userId: 502,
    firstName: "Noah",
    lastName: "Nobody",
    directManager: "Sam",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "5:10 PM", does: "sends the Compliance Form" },
    ],
  },
  {
    userId: 503,
    firstName: "Ava",
    lastName: "Anyone",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "8:00 PM", does: "sends the Compliance Form, but its webhook never arrives" },
      { at: "7:00 AM tomorrow", note: "Ava's Escalation was held too, but the app looks again and finds her Compliance Form" },
    ],
    gets: [{ at: "5:30 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }],
  },
  {
    userId: 504,
    firstName: "Leo",
    lastName: "Placeholder",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "1:00 PM", does: "clocks out" },
    ],
    gets: [{ at: "1:30 PM", message: "Reminder", shift: "9:00 am – 1:00 pm" }],
  },
  {
    userId: 505,
    firstName: "Ella",
    lastName: "Invented",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "12:30 PM", does: "starts a break" },
      { at: "1:00 PM", does: "ends the break" },
      { at: "5:00 PM", does: "clocks out" },
    ],
    // One, for the whole Shift, and nothing at lunch.
    gets: [{ at: "5:30 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }],
  },
  {
    userId: 509,
    firstName: "Ruby",
    lastName: "Makebelieve",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      // Longer than the Grace Period, so a Shift ending here would bring a Reminder.
      { at: "12:15 PM", does: "starts a break", records: "a second apart" },
      { at: "1:00 PM", does: "ends the break", records: "a second apart" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "5:10 PM", does: "sends the Compliance Form" },
    ],
  },
  {
    userId: 506,
    firstName: "Finn",
    lastName: "Fictional",
    directManager: "Priya",
    scheduled: { from: "9:00 AM", to: "5:00 PM" },
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", note: "Finn's Scheduled Shift ends, but he forgets to clock out" },
      { at: "8:00 PM", does: "clocks out" },
    ],
    gets: [{ at: "5:30 PM", message: "still clocked in Reminder", shift: "9:00 am, scheduled to end 5:00 pm" }],
  },
  {
    userId: 507,
    firstName: "Gus",
    lastName: "Madeup",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "5:10 PM", does: "has the Shift deleted by an Admin" },
    ],
  },
  {
    userId: 508,
    firstName: "Hugo",
    lastName: "Dummy",
    directManager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "5:10 PM", does: "has the Shift deleted by an Admin" },
      { at: "7:00 PM", does: "has the Shift added back by an Admin" },
    ],
    // Its Grace Period is long over, so at the next cron run.
    gets: [{ at: "7:01 PM", message: "Reminder", shift: "9:00 am – 5:00 pm" }],
  },
  {
    userId: 30,
    firstName: "Sam",
    lastName: "Sample",
    // Not an Admin: he hears only about the people he manages.
    gets: [{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: { Mia: "9:00 am – 5:00 pm" } }],
  },
  {
    userId: 31,
    firstName: "Priya",
    lastName: "Pretend",
    role: "Admin",
    gets: [
      // Once, though she's both Leo's direct manager and an Admin.
      { at: "5:30 PM", message: "Escalation", about: "Leo", shift: "9:00 am – 1:00 pm" },
      { at: "7:00 AM tomorrow", message: "Escalation Summary", naming: HELD_FOR_ADMINS },
    ],
  },
  {
    userId: 1,
    firstName: "Olive",
    lastName: "Owner",
    role: "owner",
    gets: [
      { at: "5:30 PM", message: "Escalation", about: "Leo", shift: "9:00 am – 1:00 pm" },
      { at: "7:00 AM tomorrow", message: "Escalation Summary", naming: HELD_FOR_ADMINS },
    ],
  },
  { userId: 32, firstName: "Ben", lastName: "Bygone", role: "Admin", left: true },
];

/** The one person with this first name. */
export function person(firstName: string, company: Person[] = COMPANY): Person {
  const found = company.filter((p) => p.firstName === firstName);
  if (found.length !== 1) throw new Error(`${found.length} people in the company are called ${firstName}, and it takes exactly one.`);
  return found[0]!;
}
