/**
 * The outside lock: a second Worker that the runtime sends every outgoing
 * connection of the app to. It answers none of them, so nothing gets out, raw
 * sockets included. Replacing the app's `fetch` would miss those.
 *
 * TLS sockets and UDP fail before they reach it, so `onBlocked` doesn't hear
 * of them.
 */
import type { V4WorkerOptions } from "miniflare";

export const OUTSIDE_LOCK = "outside-lock";

/** `onBlocked` hears where each blocked call was going: its host only, as the rest could hold a key. */
export function outsideLock(compatibilityDate: string, onBlocked: (host: string) => void): V4WorkerOptions {
  return {
    name: OUTSIDE_LOCK,
    compatibilityDate,
    modules: true,
    script: `
      const block = async (env, host) => {
        await env.REPORT.fetch("http://report/", { method: "POST", body: host });
        throw new Error("The sandbox blocked a call to " + host);
      };
      export default {
        fetch: (request, env) => block(env, new URL(request.url).host),
        connect: (_socket, env) => block(env, "a raw socket"),
      };`,
    serviceBindings: {
      REPORT: async (request) => {
        onBlocked(await request.text());
        return new Response();
      },
    },
  };
}
