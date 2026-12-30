/** Runs one of the sandbox's commands as a person does, in a copy of the repo a test can change. */
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Runs `npm run <script>` in a fresh copy of the repo, once `change` has been at it. */
export async function runInCopy(script: string, change: (copy: string) => void = () => {}): Promise<{ status: number | null; output: string }> {
  const copy = mkdtempSync(join(tmpdir(), "sandbox-command-"));
  try {
    for (const path of ["package.json", "tsconfig.json", "wrangler.jsonc", "src", "migrations", "sandbox", "test/worker"]) {
      cpSync(join(root, path), join(copy, path), { recursive: true, filter: (from) => !/^\.(dev\.vars|env)/.test(basename(from)) });
    }
    symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "junction");
    change(copy);
    return await new Promise((resolve, reject) => {
      const run = spawn("npm", ["run", script], { cwd: copy, shell: process.platform === "win32" });
      let output = "";
      run.stdout.on("data", (d) => (output += d));
      run.stderr.on("data", (d) => (output += d));
      run.on("error", reject).on("close", (status) => resolve({ status, output }));
    });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** Change one piece of a file, which must be in it. */
export function replaceIn(file: string, from: string, to: string): void {
  const original = readFileSync(file, "utf8");
  if (!original.includes(from)) throw new Error(`${file} no longer has ${from}`);
  writeFileSync(file, original.replace(from, to));
}
