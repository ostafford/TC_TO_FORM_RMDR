/** Getting an app as it was at one commit (`sandbox/shared/checkout.ts`, #181), from made-up repos. */
import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOut } from "../sandbox/shared/checkout.js";
import { cleanUps } from "./tiny-app.js";

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-checkout-"));
  cleanUps.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A repo with one commit for each text, of `src/app.txt`. */
function repo(...texts: string[]) {
  const dir = folder();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
  git("init", "--quiet");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "other.txt"), "other");
  const commits = texts.map((text) => {
    writeFileSync(join(dir, "src/app.txt"), text);
    git("add", ".");
    git("commit", "--quiet", "-m", text);
    return git("rev-parse", "HEAD");
  });
  return { dir, commits };
}

it("gets only the folders asked for, as they were, from the first source that has the commit", () => {
  const real = repo("old", "new");
  const into = folder();
  checkOut(real.commits[0]!, ["src"], [folder(), repo("unrelated").dir, real.dir], into);
  expect(readFileSync(join(into, "src/app.txt"), "utf8")).toBe("old");
  expect(readdirSync(into).sort()).toEqual([".git", "src"]);
});

it("says which commit it couldn't get", () => {
  expect(() => checkOut("a".repeat(40), ["src"], [repo("one").dir], folder())).toThrow("Couldn't get the commit aaaaaaa: ");
});

it.each(["128938d", "--upload-pack=touch /tmp/x", ""])("refuses %j, which isn't a full commit id", (commit) => {
  expect(() => checkOut(commit, ["src"], [], folder())).toThrow("isn't a full commit id");
});
