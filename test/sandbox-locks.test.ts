/**
 * The two locks every sandbox starts behind (`sandbox/shared/`, #175): only
 * its own settings reach the app, and nothing gets out. Each test starts a
 * tiny app of its own, never this one.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSandbox, type Sandbox } from "../sandbox/shared/start.js";

const cleanUps: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanUps.splice(0).reverse()) await f();
});

const PLAIN_APP = `export default { fetch: (request, env) => Response.json(env) };`;

/** A tiny app in a folder of its own, with `config` on top of the least a config needs. */
function app(script: string, config: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-locks-"));
  cleanUps.push(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    "worker.js": script,
    "wrangler.json": JSON.stringify({ name: "tiny-app", main: "worker.js", compatibility_date: "2026-08-15", ...config }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) writeFileSync(join(dir, name), text);
  return join(dir, "wrangler.json");
}

async function start(configPath: string, settings: Record<string, string> = {}, databases: Record<string, string> = {}): Promise<Sandbox> {
  const sandbox = await startSandbox({ configPath, settings, databases });
  cleanUps.push(() => sandbox.stop());
  return sandbox;
}

/** The message a refused start gives. Fails if it starts. */
async function refusal(...args: Parameters<typeof start>): Promise<string> {
  try {
    await start(...args);
  } catch (e) {
    return String((e as Error).message);
  }
  throw new Error("the sandbox started");
}

describe("the settings lock", { timeout: 30_000 }, () => {
  it("gives the app the sandbox's own settings and nothing else", async () => {
    const sandbox = await start(app(PLAIN_APP), { GREETING: "made-up" });
    expect(await (await sandbox.fetch("/")).json()).toEqual({ GREETING: "made-up" });
  });

  it.each([
    ["a key in .dev.vars", {}, { ".dev.vars": "REAL_KEY='real-value-1'\n" }, "REAL_KEY"],
    ["a key in .env", {}, { ".env": "REAL_KEY='real-value-1'\n" }, "REAL_KEY"],
    ["another value for a setting it has", {}, { ".dev.vars": "GREETING='real-value-1'\n" }, "GREETING"],
    ["a setting in the config", { vars: { SURPRISE: "real-value-1" } }, {}, "SURPRISE"],
    ["a value built into the code", { define: { SURPRISE: '"real-value-1"' } }, {}, "SURPRISE"],
    ["a build step of its own", { build: { command: "node -e 0 real-value-1" } }, {}, "build.command"],
    ["a setting Wrangler can't read", { vars: "real-value-1" }, {}, "wrangler.json"],
    ["another database id", { d1_databases: [{ binding: "DATA", database_name: "d", database_id: "real-value-1" }] }, {}, "DATA"],
    ["another preview database id", { d1_databases: [{ binding: "DATA", database_name: "d", database_id: "local-only", preview_database_id: "real-value-1" }] }, {}, "DATA"],
    ["a database it doesn't know", { d1_databases: [{ binding: "MORE", database_name: "d", database_id: "real-value-1" }] }, {}, "MORE"],
    ["another kind of storage", { kv_namespaces: [{ binding: "CACHE", id: "real-value-1" }] }, {}, "CACHE"],
    ["a link to another Worker", { services: [{ binding: "OTHER", service: "real-value-1" }] }, {}, "OTHER"],
  ])("stops on %s, naming it and never its value", async (_what, config, files, name) => {
    const message = await refusal(app(PLAIN_APP, config, files), { GREETING: "made-up" }, { DATA: "local-only" });
    expect(message).toContain(name);
    expect(message).not.toContain("real-value-1");
  });
});

describe("the build", { timeout: 30_000 }, () => {
  it("doesn't print the code when it fails, as that could hold a key", async () => {
    const message = await refusal(app(`const KEY = "real-value-1" oops;`));
    expect(message).toContain("didn't build");
    expect(message).not.toContain("real-value-1");
  });

  it("doesn't build in this machine's NODE_ENV", async () => {
    vi.stubEnv("NODE_ENV", "real-value-1");
    cleanUps.push(() => vi.unstubAllEnvs());
    const sandbox = await start(app(`export default { fetch: () => new Response(process.env.NODE_ENV) };`));
    expect(await (await sandbox.fetch("/")).text()).toBe("production");
  });
});

// Every way out a Worker has: each opens a connection to `port` on this machine.
const WAYS_OUT_APP = `
import { connect } from "cloudflare:sockets";
import net from "node:net";
import http from "node:http";
const socket = async (open, port) => {
  const s = open({ hostname: "127.0.0.1", port });
  const w = s.writable.getWriter();
  await w.write(new TextEncoder().encode("GET / HTTP/1.0\\r\\n\\r\\n"));
  const { value } = await s.readable.getReader().read();
  if (!value) throw new Error("closed");
};
const nodeSocket = (from, port) => new Promise((resolve, reject) => {
  const s = from.connect(port, "127.0.0.1", () => s.write("GET / HTTP/1.0\\r\\n\\r\\n"));
  s.on("data", resolve).on("error", reject).on("close", () => reject(new Error("closed")));
});
const ways = {
  fetch: (port) => fetch("http://127.0.0.1:" + port),
  "node:http": (port) => new Promise((resolve, reject) => http.get("http://127.0.0.1:" + port, resolve).on("error", reject)),
  socket: (port) => socket(connect, port),
  "computed import": async (port) => socket((await import(["cloudflare", "sockets"].join(":"))).connect, port),
  "node:net": (port) => nodeSocket(net, port),
  getBuiltinModule: (port) => nodeSocket(process.getBuiltinModule("node:net"), port),
  connecteam: () => fetch("https://api.connecteam.com/users/v1/users"),
};
export default {
  async fetch(request) {
    const url = new URL(request.url);
    try {
      await ways[url.searchParams.get("way")](Number(url.searchParams.get("port")));
      return new Response("got out");
    } catch {
      return new Response("failed");
    }
  },
};`;

/** A real server on this machine, counting who gets through to it. */
async function realServer() {
  const seen = { port: 0, connections: 0 };
  const server: Server = createServer((_req, res) => void res.end("real"));
  server.on("connection", () => seen.connections++);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanUps.push(() => new Promise((r) => server.close(r)));
  seen.port = (server.address() as AddressInfo).port;
  return seen;
}

describe("the outside lock", { timeout: 30_000 }, () => {
  it("fails every call out, reaches nothing, and lists what was tried", async () => {
    const real = await realServer();
    const sandbox = await start(app(WAYS_OUT_APP));
    const tried: Record<string, string> = {};
    for (const way of ["fetch", "node:http", "socket", "computed import", "node:net", "getBuiltinModule", "connecteam"]) {
      const before = sandbox.blocked.length;
      tried[way] = await (await sandbox.fetch(`/?way=${encodeURIComponent(way)}&port=${real.port}`)).text();
      expect(sandbox.blocked.length, way).toBeGreaterThan(before);
    }
    expect(new Set(Object.values(tried)), JSON.stringify(tried)).toEqual(new Set(["failed"]));
    expect(real.connections).toBe(0);
    expect(sandbox.blocked).toContain("api.connecteam.com");
  });

  it("doesn't follow a redirect the app answers with", async () => {
    const real = await realServer();
    const sandbox = await start(app(`export default { fetch: () => Response.redirect("http://127.0.0.1:${real.port}/", 307) };`));
    const { status } = await sandbox.fetch("/", { method: "POST", headers: { "x-key": "made-up" }, body: "{}" });
    expect(status).toBe(307);
    expect(real.connections).toBe(0);
  });
});

describe("the shared half", () => {
  it("knows nothing about this app, so another repo can copy it", () => {
    const dir = fileURLToPath(new URL("../sandbox/shared", import.meta.url));
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).not.toMatch(/connecteam|compliance|reminder|clock-out|shift|\bmia\b|migration/i);
      expect(text, f).not.toMatch(/["']\.\.\//);
    }
  });
});
