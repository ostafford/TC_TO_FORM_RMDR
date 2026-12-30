/** Gets some folders of a repo as they were at one commit. */
import { spawnSync } from "node:child_process";

/**
 * Puts `folders`, as they were at `commit`, into the empty folder `into`. Tries
 * each of `sources`, a path or a URL, until one has the commit: a clone may
 * hold only the newest.
 */
export function checkOut(commit: string, folders: string[], sources: string[], into: string): void {
  // In full, as a server won't look up a short one.
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`"${commit}" isn't a full commit id: 40 letters and digits.`);
  // Git sets these when it runs a hook, and they'd point it at that repo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY)$/.test(name)));
  let why = "";
  const git = (...args: string[]) => {
    // Never ask for a password: nobody may be there to answer.
    const { status, stderr, error } = spawnSync("git", args, { cwd: into, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", timeout: 60_000 });
    if (status !== 0) why = error?.message ?? stderr.trim();
    return status === 0;
  };
  const done =
    git("init", "--quiet") &&
    sources.some((source) => git("fetch", "--quiet", "--depth", "1", source, commit)) &&
    git("checkout", "--quiet", "FETCH_HEAD", "--", ...folders);
  if (!done) throw new Error(`Couldn't get the commit ${commit.slice(0, 7)}: ${why}`);
}
