/**
 * What the live app should send in a go-live rehearsal (#182): what the live
 * commit's own story says. A message changed on purpose since then would
 * otherwise fail the rehearsal until it's live.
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

/** Everyone a message depends on: who gets it, and who it's about. */
function involved({ who, gets }: Due): string[] {
  switch (gets.message) {
    case "Escalation":
      return [who.firstName, gets.about];
    case "Escalation Summary":
      return [who.firstName, ...Object.keys(gets.naming)];
    case "Reminder":
    case "still clocked in Reminder":
      return [who.firstName];
  }
}

/** All that decides what someone gets, without what the story says they get. */
const whatDecides = ({ gets: _, day = [], ...rest }: Person) => ({ ...rest, day: day.filter((did) => !("note" in did)) });

/**
 * The live app's messages: when its own story says, in that story's words. But
 * both apps live through today's company, on today's settings. Where those have
 * changed, the live story is about another day, so today's says who gets what and when.
 */
export function dueFromLive(live: OwnStory, today: OwnStory): Due[] {
  const sameSettings = Object.entries(live.settings).every(([name, value]) => !(name in today.settings) || today.settings[name] === value);
  const same = new Set(
    today.company
      .filter((now) => {
        const then = live.company.find((p) => p.firstName === now.firstName);
        return sameSettings && then && isDeepStrictEqual(whatDecides(then), whatDecides(now));
      })
      .map((p) => p.firstName),
  );
  const unchanged = (due: Due) => involved(due).every((name) => same.has(name));
  // It may not know a kind of message the sandbox has only since learned to check.
  const inLiveWords: OwnStory["expected"] = (...args) => live.expected(...args) ?? today.expected(...args);
  return [...allDue(live).filter(unchanged), ...allDue(today).filter((due) => !unchanged(due)).map((due) => ({ ...due, expected: inLiveWords }))];
}
