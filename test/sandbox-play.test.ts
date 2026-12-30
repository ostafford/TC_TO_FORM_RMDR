/**
 * Playing timed steps and checking who got what (`sandbox/shared/play.ts`,
 * #179), on a tiny app that sends the messages it's told to, when it's told to.
 */
import { describe, expect, it } from "vitest";
import { startClock } from "../sandbox/shared/clock.js";
import { play, type Expected, type Step } from "../sandbox/shared/play.js";
import { app, start } from "./tiny-app.js";

/** `/plan?at=<Unix seconds>&to=..&text=..` sends at that cron run, and `/send?to=..&text=..` at once. */
const POSTMAN_APP = `
const planned = [];
const sent = [];
export default {
  fetch(request) {
    const { pathname, searchParams: q } = new URL(request.url);
    if (pathname === "/sent") return Response.json(sent);
    const message = { to: q.get("to"), text: q.get("text") };
    if (pathname === "/plan") planned.push({ at: Number(q.get("at")) * 1000, message });
    else sent.push(message);
    return new Response();
  },
  scheduled: ({ scheduledTime }) => void sent.push(...planned.filter((p) => p.at === scheduledTime).map((p) => p.message)),
};`;

const MINUTE = 60;
/** 9:00 on a made-up morning, in UTC. */
const NINE = Date.parse("2026-12-31T09:00:00Z") / 1000;
const time = (at: number) => new Date(at * 1000).toISOString().slice(11, 16);

/**
 * Ann does something at 9:01 and should hear back at 9:03. Bob should hear
 * nothing. `sends` is what the app really sends: minutes after 9:00, to whom.
 */
async function playWith(sends: [number, string, string][], expected?: Expected[]) {
  const sandbox = await start(app(POSTMAN_APP, { triggers: { crons: ["* * * * *"] } }));
  for (const [minutes, to, text] of sends) await sandbox.fetch(`/plan?at=${NINE + minutes * MINUTE}&to=${to}&text=${encodeURIComponent(text)}`);
  const clock = startClock(sandbox, NINE);
  const lines: string[] = [];
  let seen = 0;
  const steps: Step[] = [
    { at: NINE + MINUTE, what: "Ann asks", run: async () => void (await clock.fetch("/send?to=Cat&text=asked")) },
    { at: NINE + 2 * MINUTE, what: "Ann waits" },
  ];
  const result = play(
    {
      people: ["Ann", "Bob", "Cat"],
      steps,
      expected: expected ?? [
        { at: NINE + MINUTE, to: "Cat", name: "Question", words: ["asked"] },
        { at: NINE + 3 * MINUTE, to: "Ann", name: "Answer", words: ["yes", "Ann"], without: ["Bob"] },
      ],
      until: NINE + 5 * MINUTE,
    },
    {
      clock,
      show: time,
      say: (line) => lines.push(line),
      async newMessages() {
        const all = (await (await sandbox.fetch("/sent")).json()) as { to: string; text: string }[];
        const fresh = all.slice(seen);
        seen = all.length;
        return fresh;
      },
    },
  );
  return { result, lines, clock };
}

describe("playing a story", { timeout: 30_000 }, () => {
  it("runs each step at its time, and says who got what, and when", async () => {
    const { result, lines, clock } = await playWith([[3, "Ann", "yes, Ann\nsecond line"]]);
    await result;
    expect(clock.now).toBe(NINE + 5 * MINUTE);
    const said = lines.join("\n");
    expect(said).toMatch(/09:01 +Ann asks\n09:01 +Cat gets the Question:\n +\| asked\n09:02 +Ann waits\n09:03 +Ann gets the Answer:\n +\| yes, Ann\n +\| second line\n/);
    expect(said).toMatch(/Ann +09:03 +Answer\n *Bob +nothing\n *Cat +09:01 +Question$/);
  });

  it("says once what several people get together", async () => {
    const both: Expected[] = ["Ann", "Bob"].map((to) => ({ at: NINE + 3 * MINUTE, to, name: "Notice", words: ["hello"] }));
    const { result, lines } = await playWith([[3, "Ann", "hello all"], [3, "Bob", "hello all"], [1, "Cat", "x"]], [...both, { at: NINE + MINUTE, to: "Cat", name: "Question", words: ["asked"] }, { at: NINE + MINUTE, to: "Cat", name: "Note", words: ["x"] }]);
    await result;
    expect(lines.join("\n")).toMatch(/09:03 +Ann and Bob get the Notice:\n +\| hello all\n/);
    expect(lines.join("\n").match(/hello all/g)).toHaveLength(1);
  });

  it.each<[string, [number, string, string][], string[]]>([
    ["missing", [], ["Ann: should have got the Answer at 09:03, and nothing came."]],
    ["late", [[4, "Ann", "yes, Ann"]], ["Ann: should have got the Answer at 09:03, and nothing came."]],
    ["early", [[2, "Ann", "yes, Ann"]], ["Ann: got a message at 09:02 that isn't in the story. (The Answer is at 09:03.)\n| yes, Ann"]],
    ["extra", [[3, "Ann", "yes, Ann"], [4, "Ann", "yes again, Ann"]], ["Ann: got a message at 09:04 that isn't in the story.\n| yes again, Ann"]],
    ["sent twice", [[3, "Ann", "yes, Ann"], [3, "Ann", "yes, Ann"]], ["Ann: got a message at 09:03 that isn't in the story.\n| yes, Ann"]],
    ["to the wrong person", [[3, "Bob", "yes, Ann"]], ["Ann: should have got the Answer at 09:03, and nothing came.", "Bob: got a message at 09:03 that isn't in the story.\n| yes, Ann"]],
    ["to someone who isn't in it", [[3, "Ann", "yes, Ann"], [3, "user 7", "yes"]], ["user 7: got a message at 09:03 that isn't in the story.\n| yes"]],
    ["without one of its words", [[3, "Ann", "yes"]], ["Ann: the message at 09:03 isn't the Answer.\n| yes"]],
    ["with a word it mustn't have", [[3, "Ann", "yes, Ann and Bob"]], ["Ann: the message at 09:03 isn't the Answer.\n| yes, Ann and Bob"]],
  ])("stops with an error naming the person when a message is %s", async (_what, sends, problems) => {
    const { result, clock } = await playWith(sends);
    const error = await result.then(() => "nothing was wrong", (e: Error) => e.message);
    for (const problem of problems) expect(error).toContain(problem);
    // At the first wrong minute, not after the whole story.
    expect(clock.now).toBeLessThan(NINE + 5 * MINUTE);
  });

  it.each([
    ["in the clock's past", { at: NINE - MINUTE, to: "Ann" }, "before the clock"],
    ["after it stops looking, where a message would never be checked", { at: NINE + 6 * MINUTE, to: "Ann" }, "after the story ends"],
    ["for someone who isn't in it", { at: NINE + MINUTE, to: "Dan" }, "Dan isn't one of the story's people"],
  ])("won't start on a message %s", async (_what, expected, problem) => {
    const { result, clock } = await playWith([], [{ ...expected, name: "Answer", words: [] }]);
    await expect(result).rejects.toThrow(problem);
    expect(clock.now).toBe(NINE);
  });
});
