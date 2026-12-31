/**
 * The app as the sandbox runs it: the real Worker, with a pretend Connecteam
 * and a clock the story sets.
 */
import type { Env } from "../../src/env.js";
import { createWorker } from "../../src/index.js";
import { FakeConnecteam, type FakeSubmission } from "../../test/worker/fake-connecteam.js";
import { ARRIVAL_HEADER } from "../shared/clock.js";
import { COMPANY, person } from "./company.js";
import { CONNECTEAM_PATH, SCHEDULER_ID, SETTINGS, SUBMIT_PATH, type Held } from "./settings.js";

const connecteam = new FakeConnecteam({ apiKey: SETTINGS.CT_API_KEY }).addForm(Number(SETTINGS.COMPLIANCE_FORM_ID), "Daily Safety Checklist").addScheduler(SCHEDULER_ID);
for (const { userId, firstName, lastName, role, left, directManager } of COMPANY) {
  connecteam.addUser({
    userId,
    firstName,
    lastName,
    // In the API an Admin is a `manager`: docs/research/admin-usertype-and-direct-manager.md.
    ...(role ? { userType: role === "owner" ? "owner" : "manager" } : {}),
    ...(left ? { isArchived: true } : {}),
    ...(directManager ? { directManager: person(directManager).userId } : {}),
  });
}

const leftOut = new Set<number>();
/** Nobody has them as a direct manager after this, either. */
function leaveOut(userId: number) {
  leftOut.add(userId);
  connecteam.users.delete(userId);
  for (const user of connecteam.users.values()) if (user.directManager === userId) delete user.directManager;
}

let arrival = 0;
const app = createWorker({ fetchImpl: connecteam.fetch, now: () => arrival });

export default {
  ...app,
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    // For the story: every message the pretend Connecteam was asked to send, and the Compliance Form submissions, Scheduled Shifts and left-out people it has.
    if (pathname === CONNECTEAM_PATH) {
      const { dms, posts, submissions, scheduledShifts } = connecteam;
      if (request.method !== "PUT") return Response.json({ dms, posts, submissions, scheduledShifts: [...scheduledShifts], leftOut: [...leftOut] } satisfies Held);
      const held = await request.json<Partial<Held>>();
      dms.push(...(held.dms ?? []));
      posts.push(...(held.posts ?? []));
      submissions.push(...(held.submissions ?? []));
      for (const [key, shift] of held.scheduledShifts ?? []) scheduledShifts.set(key, shift);
      for (const userId of held.leftOut ?? []) leaveOut(userId);
      return new Response();
    }
    // For the story: someone sends the Compliance Form. The app hears of it only by webhook, or by asking.
    if (pathname === SUBMIT_PATH) {
      connecteam.submit(await request.json<FakeSubmission>());
      return new Response();
    }
    arrival = Number(request.headers.get(ARRIVAL_HEADER));
    if (!arrival) throw new Error(`No ${ARRIVAL_HEADER} header.`);
    return app.fetch!(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
