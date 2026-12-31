/** Which story the live app is held to in a go-live rehearsal (#182), when today's company or settings aren't the live commit's. */
import { describe, expect, it } from "vitest";
import type { Person } from "../sandbox/app/company.js";
import { dueFromLive, type OwnStory } from "../sandbox/app/live-story.js";

const words = (story: string): OwnStory["expected"] => (who, gets, at) => ({ at, to: who.firstName, name: gets.message, words: [story] });

const mia = (gets: string, out = "5:00 PM"): Person => ({
  userId: 1,
  firstName: "Mia",
  lastName: "Example",
  day: [{ at: out, does: "clocks out" }],
  gets: [{ at: gets, message: "Reminder", shift: "9:00 am – 5:00 pm" }],
});
const leo = (gets: string): Person => ({ ...mia(gets), userId: 2, firstName: "Leo" });
const priya = (...about: [string, string][]): Person => ({
  userId: 3,
  firstName: "Priya",
  lastName: "Pretend",
  role: "Admin",
  gets: about.map(([name, at]) => ({ at, message: "Escalation", about: name, shift: "9:00 am – 5:00 pm" })),
});
const story = (name: string, company: Person[], settings: Record<string, string> = { GRACE: "30" }): OwnStory => ({ company, settings, expected: words(name) });

/** Each message as "who at when, in whose words". */
const told = (live: OwnStory, today: OwnStory) =>
  dueFromLive(live, today)
    .map(({ who, gets, expected }) => `${who.firstName}${"about" in gets ? ` about ${gets.about}` : ""} at ${gets.at}, ${expected(who, gets, 0, 0).words[0]}`)
    .sort();

describe("what the live app should send", () => {
  it("is what its own story says, when only the messages have changed", () => {
    const live = story("live", [mia("5:30 PM"), priya(["Mia", "9:30 PM"])]);
    expect(told(live, story("today", [mia("5:35 PM"), priya()]))).toEqual(["Mia at 5:30 PM, live", "Priya about Mia at 9:30 PM, live"]);
  });

  it("is today's, in the live words, for someone new and every message about them", () => {
    const live = story("live", [mia("5:30 PM"), priya(["Mia", "9:30 PM"])]);
    const today = story("today", [mia("5:35 PM"), leo("1:30 PM"), priya(["Mia", "9:35 PM"], ["Leo", "5:30 PM"])]);
    expect(told(live, today)).toEqual(["Leo at 1:30 PM, live", "Mia at 5:30 PM, live", "Priya about Leo at 5:30 PM, live", "Priya about Mia at 9:30 PM, live"]);
  });

  it("is today's for someone whose day has changed, and nothing for someone gone", () => {
    const live = story("live", [mia("5:30 PM"), leo("1:30 PM"), priya(["Mia", "9:30 PM"], ["Leo", "5:30 PM"])]);
    const today = story("today", [mia("6:30 PM", "6:00 PM"), priya(["Mia", "8:30 PM"])]);
    expect(told(live, today)).toEqual(["Mia at 6:30 PM, live", "Priya about Mia at 8:30 PM, live"]);
  });

  it("is today's for everyone once a setting both have has changed, but not for a new setting", () => {
    const live = story("live", [mia("5:30 PM")]);
    expect(told(live, story("today", [mia("6:00 PM")], { GRACE: "60" }))).toEqual(["Mia at 6:00 PM, live"]);
    expect(told(live, story("today", [mia("6:00 PM")], { GRACE: "30", NEW: "1" }))).toEqual(["Mia at 5:30 PM, live"]);
  });

  it("is in today's words for a kind of message the live story can't describe", () => {
    const live = { ...story("live", []), expected: (() => undefined) as unknown as OwnStory["expected"] };
    expect(told(live, story("today", [mia("5:30 PM")]))).toEqual(["Mia at 5:30 PM, today"]);
  });
});
