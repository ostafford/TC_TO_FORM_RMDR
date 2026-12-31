/**
 * What the live app should send in a go-live rehearsal (#182): what the live
 * commit's own story says. A message changed on purpose since then would
 * otherwise fail the rehearsal until it's live. Someone the two stories can't
 * agree on sits it out (#192).
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Gets, Person } from "./company.js";
import type { expected } from "./story.js";

/** The parts of a commit's sandbox that say who gets what. */
export interface OwnStory {
  company: Person[];
  settings: Record<string, string>;
  expected: typeof expected;
}

/** One message someone should get, and the story that knows its words. */
export interface Due {
  who: Person;
  gets: Gets;
  expected: typeof expected;
}

/** Loads the story in a checkout of the live commit, and has it speak about `company`, today's. */
export async function loadLiveStory(checkout: string, company: Person[]): Promise<OwnStory> {
  const load = (file: string) => import(pathToFileURL(join(checkout, "sandbox/app", file)).href);
  const [{ COMPANY }, { SETTINGS }, { expected }] = (await Promise.all(["company.ts", "settings.ts", "story.ts"].map(load))) as [
    { COMPANY: Person[] },
    { SETTINGS: Record<string, string> },
    Pick<OwnStory, "expected">,
  ];
  const own = [...COMPANY];
  // Its `expected` looks names up in its own list, and today's people play the day.
  COMPANY.splice(0, COMPANY.length, ...company);
  return { company: own, settings: SETTINGS, expected };
}

export const allDue = ({ company, expected }: OwnStory): Due[] => company.flatMap((who) => (who.gets ?? []).map((gets) => ({ who, gets, expected })));

export type Why = "new" | "changed" | "moved";

/** Whose Shifts a message is about. */
function about({ who, gets }: Due): string[] {
  switch (gets.message) {
    case "Escalation":
      return [gets.about];
    case "Escalation Summary":
      return Object.keys(gets.naming);
    case "Reminder":
    case "still clocked in Reminder":
      return [who.firstName];
  }
}

/** All that decides what someone gets, without what the story says they get. */
const whatDecides = ({ gets: _, day = [], ...rest }: Person) => ({ ...rest, day: day.filter((did) => !("note" in did)) });

/** How many Reminders each person gets, and how many Escalations about each other person, from the live app and from the new one. An Escalation Summary counts as one about each person in it. */
function countByApp(story: OwnStory, onLiveApp: (at: string) => boolean) {
  const counts = new Map<string, { name: string; live: number; new: number }>();
  for (const due of allDue(story)) {
    for (const name of about(due)) {
      const kind = due.gets.message.endsWith("Reminder") ? "Reminder" : "Escalation";
      const key = `${kind} to ${due.who.firstName} about ${name}`;
      const count = counts.get(key) ?? { name, live: 0, new: 0 };
      count[onLiveApp(due.gets.at) ? "live" : "new"]++;
      counts.set(key, count);
    }
  }
  return counts;
}

/** The message without anyone who isn't `playing`, or none if that leaves nobody. */
function among(playing: Set<string>, due: Due): Due[] {
  if (!playing.has(due.who.firstName)) return [];
  const names = about(due).filter((name) => playing.has(name));
  if (!names.length) return [];
  const { gets } = due;
  return ["naming" in gets ? { ...due, gets: { ...gets, naming: Object.fromEntries(names.map((name) => [name, gets.naming[name]!])) } } : due];
}

/**
 * Who sits the rehearsal out, and what everyone else should get. The live app is
 * held to its own story, in that story's words, and the new one to today's. But both live on
 * today's settings. Where those have changed, today's story says who gets what
 * and when on the live app too. `onLiveApp` says whether it's the one running at a time.
 */
export function planRehearsal(live: OwnStory, today: OwnStory, onLiveApp: (at: string) => boolean): { leftOut: Map<string, Why>; due: Due[] } {
  const sameSettings = Object.entries(live.settings).every(([name, value]) => !(name in today.settings) || today.settings[name] === value);
  const leftOut = new Map<string, Why>();
  for (const now of today.company) {
    const then = live.company.find((p) => p.firstName === now.firstName);
    if (!then) leftOut.set(now.firstName, "new");
    else if (!isDeepStrictEqual(whatDecides(then), whatDecides(now))) leftOut.set(now.firstName, "changed");
  }
  const before = countByApp(live, onLiveApp);
  for (const [key, now] of countByApp(today, onLiveApp)) {
    const then = before.get(key);
    // More from one app and fewer from the other. One only added or dropped is still checked.
    if (then && (now.live - then.live) * (now.new - then.new) < 0 && !leftOut.has(now.name)) leftOut.set(now.name, "moved");
  }
  const playing = new Set(today.company.map((p) => p.firstName).filter((name) => !leftOut.has(name)));

  // It may not know a kind of message the sandbox has only since learned to check.
  const inLiveWords: OwnStory["expected"] = (...args) => live.expected(...args) ?? today.expected(...args);
  const fromLive = sameSettings ? allDue(live) : allDue(today).map((due) => ({ ...due, expected: inLiveWords }));
  const due = [...fromLive.filter(({ gets }) => onLiveApp(gets.at)), ...allDue(today).filter(({ gets }) => !onLiveApp(gets.at))];
  const kept = due.flatMap((d) => among(playing, d));
  // It would pass without having checked anything.
  if (leftOut.size && !kept.length) throw new Error(`Everyone who gets a message is left out (${[...leftOut.keys()].join(", ")}), so there's nothing to rehearse.`);
  return { leftOut, due: kept };
}
