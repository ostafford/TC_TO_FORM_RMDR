/**
 * Plays a story: timed steps in order, on a clock, looking after every minute
 * at who got a message. Stops at the first minute that isn't as the story
 * says. Times are in Unix seconds.
 */
import type { Clock } from "./clock.js";

/** Something that happens at a time. With no `run`, it's only said. */
export interface Step {
  at: number;
  what: string;
  /** Any lines it returns are said under `what`. */
  run?(): Promise<void | string[]>;
}

/** A message someone should get: at `at`, with each of `words` in it and none of `without`. */
export interface Expected {
  at: number;
  to: string;
  name: string;
  words: string[];
  without?: string[];
}

export interface Sent {
  to: string;
  text: string;
}

export interface Story {
  /** Everyone in it, in the order to report them. Someone with nothing expected should get nothing. */
  people: string[];
  steps: Step[];
  expected: Expected[];
  /** When to stop looking for messages nobody should get. */
  until: number;
}

export interface Stage {
  clock: Clock;
  /** Every message sent since the last look, to anyone. */
  newMessages(): Promise<Sent[]>;
  /** A time, as the story's people would read it. */
  show(at: number): string;
  say(line: string): void;
}

const MINUTE = 60;
const fits = (e: Expected, text: string) => e.words.every((w) => text.includes(w)) && !(e.without ?? []).some((w) => text.includes(w));
const quoted = (text: string, indent = "") => text.split("\n").map((line) => `${indent}| ${line}`.trimEnd());
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Throws at the first minute with a message missing, extra, wrong or to someone else, naming each person it's wrong for. */
export async function play(story: Story, { clock, newMessages, show, say }: Stage): Promise<void> {
  const times = [...story.steps, ...story.expected].map((s) => s.at);
  if (times.some((at) => at < clock.now)) throw new Error("The story has something before the clock's own time.");
  // It would never be played or looked for, and the story would still pass.
  if (times.some((at) => at > story.until)) throw new Error("The story has something after the story ends.");
  const stranger = story.expected.find((e) => !story.people.includes(e.to));
  if (stranger) throw new Error(`${stranger.to} isn't one of the story's people.`);

  // Every minute, so a message is known to the minute, and any step between two.
  const stops = new Set([...times, story.until]);
  for (let minute = Math.ceil(clock.now / MINUTE) * MINUTE; minute <= story.until; minute += MINUTE) stops.add(minute);

  const width = Math.max(...[...stops].map((at) => show(at).length));
  const margin = " ".repeat(width + 2);
  const got = new Map<string, string[]>(story.people.map((p) => [p, []]));

  for (const now of [...stops].sort((a, b) => a - b)) {
    await clock.goTo(now);
    const tell = (what: string) => say(`${show(now).padStart(width)}  ${what}`);
    for (const step of story.steps.filter((s) => s.at === now)) {
      let lines: string[] = [];
      try {
        lines = (await step.run?.()) ?? [];
      } catch (e) {
        throw new Error(`At ${show(now)}, ${(e as Error).message}`, { cause: e });
      }
      tell(step.what);
      for (const line of lines.flatMap((l) => quoted(l, margin))) say(line);
    }

    const wanted = story.expected.filter((e) => e.at === now);
    const unasked: Sent[] = [];
    const arrived = new Map<string, { name: string; text: string; to: string[] }>();
    for (const sent of await newMessages()) {
      const i = wanted.findIndex((e) => e.to === sent.to && fits(e, sent.text));
      if (i < 0) {
        unasked.push(sent);
        continue;
      }
      const [{ name }] = wanted.splice(i, 1) as [Expected];
      const key = `${name}\n${sent.text}`;
      arrived.set(key, { name, text: sent.text, to: [...(arrived.get(key)?.to ?? []), sent.to] });
      got.get(sent.to)!.push(`${show(now)} ${name}`);
    }

    const problems: string[] = [];
    for (const sent of unasked) {
      const i = wanted.findIndex((e) => e.to === sent.to);
      const other = story.expected.find((e) => e.to === sent.to && e.at > now && fits(e, sent.text));
      const what =
        i >= 0
          ? `the message at ${show(now)} isn't the ${wanted.splice(i, 1)[0]!.name}.`
          : `got a message at ${show(now)} that isn't in the story.${other ? ` (The ${other.name} is at ${show(other.at)}.)` : ""}`;
      problems.push([`${sent.to}: ${what}`, ...quoted(sent.text)].join("\n"));
    }
    for (const e of wanted) problems.push(`${e.to}: should have got the ${e.name} at ${show(e.at)}, and nothing came.`);
    if (problems.length) throw new Error(problems.join("\n"));

    for (const { name, text, to } of arrived.values()) {
      tell(`${list(to)} get${to.length > 1 ? "" : "s"} the ${name}:`);
      for (const line of quoted(text, margin)) say(line);
    }
  }

  say("");
  say("Who got what:");
  const longest = Math.max(...story.people.map((p) => p.length));
  for (const [person, messages] of got) say(`  ${person.padEnd(longest)}  ${messages.join(", ") || "nothing"}`);
}
