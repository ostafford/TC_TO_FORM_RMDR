/**
 * The app as the sandbox runs it: the real Worker, with a pretend Connecteam
 * and a clock the story sets.
 */
import type { Env } from "../../src/env.js";
import { createWorker } from "../../src/index.js";
import { FakeConnecteam } from "../../test/worker/fake-connecteam.js";
import { ARRIVAL_HEADER } from "../shared/clock.js";
import { MESSAGES_PATH, MIA, SAM, SETTINGS } from "./settings.js";

const connecteam = new FakeConnecteam({ apiKey: SETTINGS.CT_API_KEY })
  .addUser(MIA)
  .addUser(SAM)
  .addForm(Number(SETTINGS.COMPLIANCE_FORM_ID), "Daily Safety Checklist");

let arrival = 0;
const app = createWorker({ fetchImpl: connecteam.fetch, now: () => arrival });

export default {
  ...app,
  async fetch(request, env, ctx) {
    // For the story: every message the pretend Connecteam was asked to send.
    if (new URL(request.url).pathname === MESSAGES_PATH) {
      return Response.json({ dms: connecteam.dms, posts: connecteam.posts });
    }
    arrival = Number(request.headers.get(ARRIVAL_HEADER));
    if (!arrival) throw new Error(`No ${ARRIVAL_HEADER} header.`);
    return app.fetch!(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
