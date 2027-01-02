/** Who takes part in a go-live planRehearsal, and which story each app is held to (#182, #192), when today's company or settings aren't the live commit's. */
import { describe, expect, it } from "vitest";
import type { Gets, Person } from "../sandbox/app/company.js";
import { planRehearsal, type OwnStory } from "../sandbox/app/live-story.js";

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

/** The new app takes over at 10:05 PM: every time here is that evening, or "tomorrow". */
const onLiveApp = (at: string) => !at.endsWith("tomorrow") && !/^(10:(0[6-9]|[1-5])|11:).* PM$/.test(at);

/** Each message as "who at when, in whose words". */
const told = (live: OwnStory, today: OwnStory) =>
  planRehearsal(live, today, onLiveApp)
    .due.map(({ who, gets, expected }) => `${who.firstName}${"about" in gets ? ` about ${gets.about}` : "naming" in gets ? ` naming ${Object.keys(gets.naming).join(", ")}` : ""} at ${gets.at}, ${expected(who, gets, 0, 0).words[0]}`)
    .sort();
const leftOut = (live: OwnStory, today: OwnStory) => Object.fromEntries(planRehearsal(live, today, onLiveApp).leftOut);

/** Priya, with one Escalation Summary at 7:00 AM. */
const priyaAt7 = (...names: string[]): Person => ({
  ...priya(),
  gets: [{ at: "7:00 AM tomorrow", message: "Escalation Summary", naming: Object.fromEntries(names.map((name) => [name, "9:00 am – 5:00 pm"])) }],
});

describe("what each app should send", () => {
  it("is what the live story says until the new app takes over, and today's after, when only the messages have changed", () => {
    const live = story("live", [mia("5:30 PM"), priyaAt7("Mia")]);
    const today = story("today", [mia("5:35 PM"), priyaAt7("Mia")]);
    expect(told(live, today)).toEqual(["Mia at 5:30 PM, live", "Priya naming Mia at 7:00 AM tomorrow, today"]);
    expect(leftOut(live, today)).toEqual({});
  });

  it("leaves out someone new, and every message about them", () => {
    const live = story("live", [mia("5:30 PM"), priya(["Mia", "9:30 PM"])]);
    const today = story("today", [mia("5:35 PM"), leo("1:30 PM"), priya(["Mia", "9:35 PM"], ["Leo", "5:30 PM"])]);
    expect(told(live, today)).toEqual(["Mia at 5:30 PM, live", "Priya about Mia at 9:30 PM, live"]);
    expect(leftOut(live, today)).toEqual({ Leo: "new" });
  });

  it("leaves out someone whose day has changed, whichever app would have sent it, and someone gone", () => {
    const live = story("live", [mia("5:30 PM"), leo("1:30 PM"), { ...leo("5:30 PM"), userId: 4, firstName: "Ava" }, priya(["Mia", "9:30 PM"], ["Leo", "5:30 PM"], ["Ava", "9:30 PM"], ["Ava", "7:00 AM tomorrow"])]);
    const today = story("today", [mia("6:30 PM", "6:00 PM"), { ...leo("5:30 PM"), userId: 4, firstName: "Ava" }, priya(["Mia", "10:30 PM"], ["Ava", "9:30 PM"], ["Ava", "7:00 AM tomorrow"])]);
    expect(told(live, today)).toEqual(["Ava at 5:30 PM, live", "Priya about Ava at 7:00 AM tomorrow, today", "Priya about Ava at 9:30 PM, live"]);
    expect(leftOut(live, today)).toEqual({ Mia: "changed" });
  });

  it("keeps the others in an Escalation Summary that names someone left out, and drops one left with nobody", () => {
    const sam = (...names: string[]) => ({ ...priyaAt7(...names), userId: 5, firstName: "Sam" });
    const live = story("live", [mia("5:30 PM"), priyaAt7("Mia"), { ...sam(), gets: [] }]);
    const today = story("today", [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Mia", "Leo"), sam("Leo")]);
    expect(told(live, today)).toEqual(["Mia at 5:30 PM, live", "Priya naming Mia at 7:00 AM tomorrow, today"]);
  });

  it("leaves out whoever a message is about when it moves across the takeover, either way", () => {
    const held = [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Mia", "Leo")];
    const sent: Person[] = [mia("5:30 PM"), leo("5:30 PM"), { ...priya(["Mia", "9:30 PM"]), gets: [...priya(["Mia", "9:30 PM"]).gets!, ...priyaAt7("Leo").gets!] }];
    for (const [live, today] of [[held, sent], [sent, held]] as const) {
      expect(leftOut(story("live", live), story("today", today))).toEqual({ Mia: "moved" });
      expect(told(story("live", live), story("today", today))).toEqual(["Leo at 5:30 PM, live", "Priya naming Leo at 7:00 AM tomorrow, today"]);
    }
    expect(leftOut(story("live", [mia("5:30 PM"), leo("5:30 PM")]), story("today", [mia("10:10 PM"), leo("5:30 PM")]))).toEqual({ Mia: "moved" });
  });

  it("leaves out whoever a message is about when it moves, though a setting has changed too", () => {
    expect(leftOut(story("live", [mia("5:30 PM"), leo("5:30 PM")]), story("today", [mia("10:10 PM"), leo("5:30 PM")], { GRACE: "31" }))).toEqual({ Mia: "moved" });
  });

  it("leaves out whoever a message is about when it's added or dropped, on either app", () => {
    const one = [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Mia", "Leo")];
    const others = ["Leo at 5:30 PM, live", "Priya naming Leo at 7:00 AM tomorrow, today"];
    const without: Person[][] = [
      // Nothing for her, her Reminder only, and the Escalation only.
      [{ ...mia("5:30 PM"), gets: [] }, leo("5:30 PM"), priyaAt7("Leo")],
      [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Leo")],
      [{ ...mia("5:30 PM"), gets: [] }, leo("5:30 PM"), priyaAt7("Mia", "Leo")],
    ];
    for (const two of without) {
      for (const [live, today] of [[one, two], [two, one]] as const) {
        expect(leftOut(story("live", live), story("today", today))).toEqual({ Mia: "added or dropped" });
        expect(told(story("live", live), story("today", today))).toEqual(others);
      }
    }
  });

  it("leaves out whoever gets one more or one fewer than before, though a setting has changed too", () => {
    const once = [mia("5:30 PM"), leo("5:30 PM")];
    const twice = [{ ...mia("5:30 PM"), gets: [...mia("5:30 PM").gets!, ...mia("7:00 AM tomorrow").gets!] }, leo("5:30 PM")];
    for (const [live, today] of [[once, twice], [twice, once]] as const) {
      for (const GRACE of ["30", "31"]) expect(leftOut(story("live", live), story("today", today, { GRACE }))).toEqual({ Mia: "added or dropped" });
    }
  });

  it("says a message moved when one of several did", () => {
    const gets = (...at: string[]): Person => ({ ...mia(""), gets: at.flatMap((time) => mia(time).gets!) });
    const live = story("live", [gets("1:30 PM", "5:30 PM", "7:00 AM tomorrow"), leo("5:30 PM")]);
    const today = story("today", [gets("5:30 PM", "7:00 AM tomorrow", "7:00 AM tomorrow"), leo("5:30 PM")]);
    expect(leftOut(live, today)).toEqual({ Mia: "moved" });
  });

  it("keeps whoever a message is about when only who it's to has joined, left or changed", () => {
    const zane = (gets: Gets[]): Person => ({ ...priya(), userId: 6, firstName: "Zane", gets });
    const same = [mia("5:30 PM"), priyaAt7("Mia")];
    const withZane = [...same, zane(priyaAt7("Mia").gets!)];
    expect(leftOut(story("live", same), story("today", withZane))).toEqual({ Zane: "new" });
    expect(leftOut(story("live", withZane), story("today", same))).toEqual({});
    const { role: _, ...staff } = zane([]);
    expect(leftOut(story("live", withZane), story("today", [...same, staff]))).toEqual({ Zane: "changed" });
    expect(told(story("live", withZane), story("today", [...same, staff]))).toEqual(["Mia at 5:30 PM, live", "Priya naming Mia at 7:00 AM tomorrow, today"]);
  });

  it("refuses to rehearse when that leaves no message to check", () => {
    expect(() => planRehearsal(story("live", [mia("5:30 PM")]), story("today", [mia("6:30 PM", "6:00 PM")]), onLiveApp)).toThrow(
      "Everyone who gets a message is left out (Mia), so there's nothing to rehearse.",
    );
  });

  it("refuses to rehearse when that leaves no Escalation to check, though a Reminder is left", () => {
    const held = [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Mia")];
    const sent = [mia("5:30 PM"), leo("5:30 PM"), priya(["Mia", "9:30 PM"])];
    const none = [mia("5:30 PM"), leo("5:30 PM"), priya()];
    for (const [live, today] of [[held, none], [none, held], [held, sent], [sent, held], [sent, none], [none, sent]] as const) {
      for (const GRACE of ["30", "31"]) {
        expect(() => planRehearsal(story("live", live), story("today", today, { GRACE }), onLiveApp)).toThrow(
          "No Escalation is left to rehearse, as these people are left out: Mia.",
        );
      }
    }
  });

  it("refuses to rehearse when that leaves no Escalation to check after the go-live, though an earlier one is left", () => {
    const sam = (gets: Gets[]): Person => ({ ...priya(), userId: 5, firstName: "Sam", gets });
    const early = [leo("5:30 PM"), priya(["Leo", "9:30 PM"])];
    const held = [mia("5:30 PM"), ...early, sam(priyaAt7("Mia").gets!)];
    const changed = [mia("5:30 PM", "5:01 PM"), ...early, sam(priyaAt7("Mia").gets!)];
    const none = [mia("5:30 PM"), ...early, sam([])];
    for (const [live, today] of [[held, changed], [held, none], [none, held]] as const) {
      expect(() => planRehearsal(story("live", live), story("today", today), onLiveApp)).toThrow(
        "No Escalation after the go-live is left to rehearse, as these people are left out: Mia.",
      );
    }
    expect(told(story("live", none), story("today", none))).toContain("Priya about Leo at 9:30 PM, live");
  });

  it("refuses to rehearse when everyone who gets an Escalation is left out, or whoever it's about has gone", () => {
    const live = story("live", [mia("5:30 PM"), leo("5:30 PM"), priyaAt7("Mia")]);
    const { role: _, ...staff } = priya();
    expect(() => planRehearsal(live, story("today", [mia("5:30 PM"), leo("5:30 PM"), staff]), onLiveApp)).toThrow(
      "No Escalation is left to rehearse, as these people are left out: Priya.",
    );
    expect(() => planRehearsal(live, story("today", [leo("5:30 PM"), priya()]), onLiveApp)).toThrow("No Escalation is left to rehearse.");
  });

  it("is today's, in the live words, once a setting both have has changed, but not for a new setting", () => {
    const live = story("live", [mia("5:30 PM")]);
    expect(told(live, story("today", [mia("6:00 PM")], { GRACE: "60" }))).toEqual(["Mia at 6:00 PM, live"]);
    expect(told(live, story("today", [mia("6:00 PM")], { GRACE: "30", NEW: "1" }))).toEqual(["Mia at 5:30 PM, live"]);
  });

  it("is in today's words for a kind of message the live story can't describe", () => {
    const live = { ...story("live", [mia("5:30 PM")]), expected: (() => undefined) as unknown as OwnStory["expected"] };
    expect(told(live, story("today", [mia("5:30 PM")], { GRACE: "60" }))).toEqual(["Mia at 5:30 PM, today"]);
  });
});
