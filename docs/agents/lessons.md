# Lessons

Mistakes earlier runs made in this repo, so the next one doesn't repeat them.
`CLAUDE.md` and the issue you're working on always win over a lesson.

## Adding one

Add a line in the same pull request as the work, when:

- the same check failed more than once,
- a review found a real bug, or
- a wrong assumption cost a retry.

One line each, newest first: the date, what to do next time, why, and the issue
number. If a lesson is already here, sharpen that line instead of adding
another. Delete one that no longer holds. Keep keys, names and other personal
details out: this repo is public.

If a test, type or lint rule could catch the mistake, add that instead.

## Lessons

- **2026-12-30:** After guarding against two events arriving in one order, check the opposite order too. A late edit after a delete was fixed first, and a late delete after an edit still removed the Shift (#151, then #155).
- **2026-12-30:** Before reporting that something wasn't sent, check what an earlier try already sent. A retry with nobody left to message looked the same as having nobody to message at all (#152).
- **2026-12-30:** Put a check that guards a write inside the write's own SQL, or save what it depends on first. A delivery handled at the same moment slipped in between the lookup and the delete. `beforeDelete` in `test/worker/harness.ts` sets this up in a test (#151).
- **2026-12-30:** When a problem pauses some work, test that closing and deleting still happen meanwhile. Pausing Reminder Tasks while the form was gone also left ticked ones open (#150).
- **2026-12-30:** A query with `deleted_at IS NULL` skips Shifts that may be restored later. Ask what they'll have missed by then. Restored Shifts never learned about a switched form (#150, then #156).
- **2026-12-30:** Check how the fake Connecteam answers an error against `docs/research/fake-vs-reality.md` before trusting a passing test. The fake sent an empty list where the real one sends a 404, which hid the bug (#150).
