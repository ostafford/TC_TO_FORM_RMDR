# Skills for agents working in this repo

Copied from Matt Pocock's public skills so that a scheduled cloud run can use
them. Such a run gets the skills saved in the repo, not the plugins on
someone's own computer or account.

| Skill | What it's for |
| --- | --- |
| `diagnosing-bugs` | Reproduce a bug before fixing it |
| `tdd` | Write a failing test, then the code that passes it |
| `code-review` | Compare a branch with `main`, against the repo's standards and the issue. Replaces Claude Code's own `code-review` in this repo |
| `codebase-design` | Words for describing how code is laid out. `tdd` refers to it |

- **Source:** <https://github.com/mattpocock/skills>, folder `skills/engineering`
- **Commit:** `558baad362af1352fb24c7998d758ba15ed8d581` (28 December 2026)
- **Licence:** MIT, in [`LICENSE-mattpocock-skills`](LICENSE-mattpocock-skills)

The files are unchanged. Only each skill's `agents/openai.yaml` is left out: it's
a label for another tool.

## Updating them

They don't update by themselves. To update, in a new branch:

1. Copy the four folders and the licence again from the source, without the
   `agents` folders.
2. Read what changed (`git diff`), because agents follow these files. Check
   whether a skill now refers to one that isn't here.
3. Change the commit above, and open a pull request.

Don't edit the copies: the next update would undo it. Rules for this repo
belong in `CLAUDE.md`.
