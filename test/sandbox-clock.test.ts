/**
 * The clock a sandbox's story moves (`sandbox/shared/clock.ts`, #177), on a
 * tiny app that writes down what reaches it and when.
 */
import { describe, expect, it } from "vitest";
import { startClock } from "../sandbox/shared/clock.js";
import { app, start } from "./tiny-app.js";

const DIARY_APP = `
const diary = [];
export default {
  fetch(request) {
    if (new URL(request.url).pathname === "/diary") return Response.json(diary);
    diary.push("webhook " + new Date(request.headers.get("x-sandbox-arrival") * 1000).toISOString());
    return new Response();
  },
  scheduled: ({ scheduledTime, cron }) => void diary.push(cron + " " + new Date(scheduledTime).toISOString()),
};`;

const EVERY_MINUTE = { triggers: { crons: ["* * * * *"] } };

/** Unix seconds for a UTC time around midnight on New Year's Eve. */
const at = (iso: string) => Date.parse(iso) / 1000;

async function diaryApp(from: string) {
  const sandbox = await start(app(DIARY_APP, EVERY_MINUTE));
  return { clock: startClock(sandbox, at(from)), diary: async () => (await sandbox.fetch("/diary")).json() };
}

describe("the clock", { timeout: 30_000 }, () => {
  it("plays every minute on the way once, in order, with webhooks at its own time", async () => {
    const { clock, diary } = await diaryApp("2026-12-31T23:57:00Z");
    await clock.goTo(at("2026-12-31T23:58:30Z"));
    await clock.fetch("/webhook", { method: "POST", headers: { "x-sandbox-arrival": "1" } });
    await clock.goTo(at("2026-12-31T23:58:30Z"));
    await clock.goTo(at("2027-01-01T00:01:00Z"));
    await clock.fetch("/webhook", { method: "POST" });
    await clock.goTo(at("2027-01-01T00:02:00Z"));
    expect(await diary()).toEqual([
      "* * * * * 2026-12-31T23:58:00.000Z",
      "webhook 2026-12-31T23:58:30.000Z",
      "* * * * * 2026-12-31T23:59:00.000Z",
      "* * * * * 2027-01-01T00:00:00.000Z",
      "* * * * * 2027-01-01T00:01:00.000Z",
      "webhook 2027-01-01T00:01:00.000Z",
      "* * * * * 2027-01-01T00:02:00.000Z",
    ]);
  });

  it("refuses to go back, and plays nothing", async () => {
    const { clock, diary } = await diaryApp("2026-12-31T23:57:00Z");
    await expect(clock.goTo(at("2026-12-31T23:56:59Z"))).rejects.toThrow("can't go back");
    await expect(clock.goTo(NaN)).rejects.toThrow("can't go back");
    await expect(clock.goTo(Infinity)).rejects.toThrow("can't go back");
    expect(clock.now).toBe(at("2026-12-31T23:57:00Z"));
    expect(await diary()).toEqual([]);
  });

  it.each([
    ["no cron", []],
    ["a cron it can't play", ["*/5 * * * *"]],
    ["a second cron", ["* * * * *", "0 9 * * *"]],
  ])("won't start on %s, rather than leave runs out", async (_what, crons) => {
    const sandbox = await start(app(DIARY_APP, { triggers: { crons } }));
    expect(() => startClock(sandbox, 0)).toThrow("can only play");
  });
});
