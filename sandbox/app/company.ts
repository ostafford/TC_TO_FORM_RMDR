/**
 * The sandbox's made-up company (#179): eight people who live through the
 * same day and night. Each entry holds one person's day and every message
 * they should get, so a new story is one new entry. Someone with no `gets`
 * should get nothing.
 *
 * Times are on the wall clock in the sandbox's time zone, such as "5:30 PM",
 * or "7:00 AM tomorrow". They're written out, not worked out from the
 * settings: a changed setting must fail the story.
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
  manager?: string;
  day?: Does[];
  gets?: Gets[];
}

export type Does =
  | { at: string; does: "clocks in" | "clocks out" | "sends the form" }
  /** The pretend Connecteam has the form, but the app is never told. */
  | { at: string; does: "sends the form, but its webhook never arrives" }
  /** Only said, to help someone reading the story. */
  | { at: string; note: string };

export type Gets =
  | { at: string; message: "Reminder" }
  /** One person's Escalation, sent outside Quiet Hours. `about` is their first name. */
  | { at: string; message: "Escalation"; about: string }
  /** `naming` is the first name of everyone in it, and nobody else may be. */
  | { at: string; message: "Escalation Summary"; naming: string[] };

export const COMPANY: Person[] = [
  {
    userId: 501,
    firstName: "Mia",
    lastName: "Example",
    manager: "Sam",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "9:30 PM", note: "Mia's Escalation is due, but Quiet Hours hold it" },
    ],
    gets: [{ at: "5:30 PM", message: "Reminder" }],
  },
  {
    userId: 502,
    firstName: "Noah",
    lastName: "Nobody",
    manager: "Sam",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "5:10 PM", does: "sends the form" },
    ],
  },
  {
    userId: 503,
    firstName: "Ava",
    lastName: "Anyone",
    manager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "5:00 PM", does: "clocks out" },
      { at: "8:00 PM", does: "sends the form, but its webhook never arrives" },
      { at: "7:00 AM tomorrow", note: "Ava's Escalation was held too, but the app looks again and finds her form" },
    ],
    gets: [{ at: "5:30 PM", message: "Reminder" }],
  },
  {
    userId: 504,
    firstName: "Leo",
    lastName: "Placeholder",
    manager: "Priya",
    day: [
      { at: "9:00 AM", does: "clocks in" },
      { at: "1:00 PM", does: "clocks out" },
    ],
    gets: [{ at: "1:30 PM", message: "Reminder" }],
  },
  {
    userId: 30,
    firstName: "Sam",
    lastName: "Sample",
    // Not an Admin: he hears only about the people he manages.
    gets: [{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: ["Mia"] }],
  },
  {
    userId: 31,
    firstName: "Priya",
    lastName: "Pretend",
    role: "Admin",
    gets: [
      // Once, though she's both Leo's direct manager and an Admin.
      { at: "5:30 PM", message: "Escalation", about: "Leo" },
      { at: "7:00 AM tomorrow", message: "Escalation Summary", naming: ["Mia"] },
    ],
  },
  {
    userId: 1,
    firstName: "Olive",
    lastName: "Owner",
    role: "owner",
    gets: [
      { at: "5:30 PM", message: "Escalation", about: "Leo" },
      { at: "7:00 AM tomorrow", message: "Escalation Summary", naming: ["Mia"] },
    ],
  },
  { userId: 32, firstName: "Ben", lastName: "Bygone", role: "Admin", left: true },
];
