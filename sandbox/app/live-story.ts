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

/** Why someone sits out until the next go-live: they're new, their day changed, or a message about them moved to the other side of the takeover. */
export type Why = "new" | "changed" | "moved";

/** Whose Shifts a message is about. */
const about = ({ who, gets }: Due): string[] => ("naming" in gets ? Object.keys(gets.naming) : "about" in gets ? [gets.about] : [who.firstName]);

/** All that decides what someone gets, without what the story says they get. */
const whatDecides = ({ gets: _, day = [], ...rest }: Person) => ({ ...rest, day: day.filter((did) => !("note" in did)) });

/** Which apps bring each person each kind of message about each other person: the live one (true), the new one (false) or both. */
function sides(story: OwnStory, onLiveApp: (at: string) => boolean) {
  const found = new Map<string, { name: string; apps: Set<boolean> }>();
  for (const due of allDue(story)) {
    const kind = due.gets.message.endsWith("Reminder") ? "Reminder" : "Escalation";
    for (const name of about(due)) {
      const key = `${kind} to ${due.who.firstName} about ${name}`;
      const { apps } = found.get(key) ?? found.set(key, { name, apps: new Set() }).get(key)!;
      apps.add(onLiveApp(due.gets.at));
    }
  }
  return found;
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
export function rehearsal(live: OwnStory, today: OwnStory, onLiveApp: (at: string) => boolean): { leftOut: Map<string, Why>; due: Due[] } {
  const sameSettings = Object.entries(live.settings).every(([name, value]) => !(name in today.settings) || today.settings[name] === value);
  const leftOut = new Map<string, Why>();
  for (const now of today.company) {
    const then = live.company.find((p) => p.firstName === now.firstName);
    if (!then) leftOut.set(now.firstName, "new");
    else if (!isDeepStrictEqual(whatDecides(then), whatDecides(now))) leftOut.set(now.firstName, "changed");
  }
  if (sameSettings) {
    const before = sides(live, onLiveApp);
    for (const [key, { name, apps }] of sides(today, onLiveApp)) {
      const then = before.get(key);
      if (then && !isDeepStrictEqual(then.apps, apps) && !leftOut.has(name)) leftOut.set(name, "moved");
    }
  }
  const playing = new Set(today.company.map((p) => p.firstName).filter((name) => !leftOut.has(name)));

  // It may not know a kind of message the sandbox has only since learned to check.
  const inLiveWords: OwnStory["expected"] = (...args) => live.expected(...args) ?? today.expected(...args);
  const fromLive = sameSettings ? allDue(live) : allDue(today).map((due) => ({ ...due, expected: inLiveWords }));
  const due = [...fromLive.filter(({ gets }) => onLiveApp(gets.at)), ...allDue(today).filter(({ gets }) => !onLiveApp(gets.at))];
  return { leftOut, due: due.flatMap((d) => among(playing, d)) };
}
