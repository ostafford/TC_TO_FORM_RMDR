# Lessons

Mistakes earlier runs made in this repo, so the next one doesn't repeat them.
`CLAUDE.md` and the issue you're working on always win over a lesson.

## Reading them

Before you plan a change, pick the tags it touches and read those lines, with
your own tags in place of these two:

```sh
grep -E '^- .*\[(timing|database)\]' docs/agents/lessons.md
```

The tags. Use only these:

- `timing`: events out of order, retries, schedules, two things at once.
- `database`: queries, writes and migrations.
- `integrations`: how an outside service or its fake behaves.
- `security`: who may call, keys, and input from outside.
- `testing`: how tests are written, run or trusted.
- `tooling`: git, GitHub, installing and building.

A new tag needs its own line above. In another repo, swap in the tags that fit.

## After a mistake

A mistake counts when the same check failed more than once, a review found a real
bug, or a wrong assumption cost a retry. Read the whole list, then do one of
these in the same pull request as the work:

- **It isn't here yet:** add one line at the top of the list, in the shape the
  others have: one or two tags, what to do next time, why, the issue and the date.
- **It's here already, so this is a repeat:** write a test, type or lint rule
  that fails on that mistake, using tools the repo already has. See it fail on the
  mistake, then delete the lesson: the check remembers it from now on.
- **It's a repeat no check can catch:** sharpen the line and add this issue's
  number.

Say in the pull request which one you did. Keep keys, names and other personal
details out of this file.

## Keeping it short

When your line takes the list past 20, tidy it in the same pull request, in a
commit of its own:

1. Merge lessons that say the same thing.
2. Delete those that no longer hold, or that a check already catches.
3. If more than 15 are left, delete the least useful until 15 are.

List every line you merged or deleted in the pull request, so Okky can bring one
back. To count them: `grep -c '^- \[' docs/agents/lessons.md`.

## The list

- [timing] When a rule that picks the best of several records is used again where they arrive one at a time, test the worse match arriving first: the better one isn't there yet to win. With the delete first, an afternoon Shift added before the morning took the morning's form, and nobody was reminded for the afternoon. (#207, 2027-01-02)
- [database] [timing] When a fix leaves a Shift open that used to have an end, check every query that needs an `end_at`, and what the Shift would lose there. Opening both Shifts on a break stopped the replacement being folded into the deleted record's Shift, so the link to the Scheduled Shift went with the old record, and so did the planned end's Reminder. (#202, 2027-01-01)
- [database] [timing] When a guarded write is refused, check that the rest of its batch changes nothing either, and test it with a Reminder that's failing and waiting to be tried again. An out-of-date break edit was refused, but working out the Shift's times after it still put the next try back to the end of the Grace Period, using up the tries early. A test that only counted Reminders passed. (#201, 2026-12-31)
- [database] When you loosen or tighten a guard in a query for one new case, write down each case it kept out, or let through, and test those again. Letting a form move while its Shift had parts left was meant for a part before a break, but also moved it out of a Shift that already held the replacement, as one with the same clock-in joins at once. Refusing every Shift on a break was meant for an evening Shift, but also took the form from a replacement on the old one's own break, or already ended at its planned end. Try a different Shift right at the edge of the new rule too, with its own Scheduled Shift: letting a form sent before the clock-in move within an hour also gave it to another Scheduled Shift 45 minutes later. When an exact match becomes the closest within a range, test two in range on the same side, and deleting the closest, as another then matches. Joining breaks within 5 seconds also joined two Shift Segments with no break between them, and left two Shifts once a wrong break was deleted. (#196, #198, #208, #227, 2027-01-02)
- [tooling] When a run claims an issue with a "Claim:" comment, make its random code with `od -An -N4 -tx1 /dev/urandom | tr -d ' \n'`, and check it isn't empty before posting the claim. `xxd` isn't installed here, so a claim went up with no code and had to be edited. (#193, 2026-12-31)
- [testing] When a check may leave things out, make it fail once nothing is left, and leave out only what the reason really covers. The go-live rehearsal passed with everyone left out while a migration emptied a table, and a message that was only added counted as one that had moved. Count what's still checked, not only whether anything is: leaving out whoever has a message added or dropped left a single Reminder and no Escalation, and it still passed until #214. Count each side of a swap on its own too: an Escalation from the live app hid that none was left for the new one. (#192, #204, #214, #222, 2027-01-02)
- [testing] When a check plays two versions of the app in one run, try a change that moves something across the swap, and a new example that only the new version gets right. Checking the live app against its own story passed new wording, but still failed a message moved past 10:05 PM and a new person showing a fixed bug, until #192 left those people out. (#182, 2026-12-31)
- [timing] When you match two records by how much they overlap, test one that's still open, one edited since its Shift was checked, and a Shift with a break. An open record counted as one second long, so an evening Shift still being worked was folded into the day's deleted one and lost its check. A checked Shift's own row also keeps its old times. Compare whole Shifts, not one part, and fix every query that compares them at once: an evening Shift took another's form, then lost its check in a second query, because its short part before a break overlapped it. Try the delete during that break too. (#167, #187, #195, 2026-12-31)
- [testing] When a check spells out a date itself, try it in every month, not only today's. `en-AU` writes "June", "July" and "Sept" in full or with four letters, so a list of three-letter months would have failed the sandbox every June, July and September. (#184, 2026-12-31)
- [testing] [database] When a test changes something midway, send every kind of input after the change, not only before it. The go-live rehearsal ran the new migrations after the day's last webhook, so one that stopped every clock-in from being saved still passed. (#181, 2026-12-31)
- [testing] When a checker walks a range, refuse whatever is asked for outside it, at both ends. The sandbox's story player refused a message expected before its clock's time, and passed one expected after its last minute without ever looking for it. (#179, 2026-12-30)
- [security] [testing] After blocking a way out, try the others for real against a local server: raw sockets, redirects your own test client follows, and values the build writes into the code. Replacing `fetch` missed raw sockets, and the locked sandbox still followed a redirect from Node. (#175, 2026-12-30)
- [timing] When a status is decided from part of a Shift, decide it again whenever more of it arrives, rather than correcting it at the one place the bug shows. Fixing `too_late` only where two parts join left it wrong when a part was deleted and restored, or came later still, and deciding it again with no time limit sent Reminders for weeks-old Shifts. (#169, 2026-12-30)
- [database] After adding a column to `shifts`, check what `#fold` in `src/store.ts` should carry over: it deletes the folded Shift's row, and its values with it. A restored Shift with a manual break lost when it was restored. (#162, 2026-12-30)
- [timing] After guarding against two events arriving in one order, check the opposite order too. A late edit after a delete was fixed first, and a late delete after an edit still removed the Shift. The same goes for a record that replaces a deleted one: write a test where it arrives before the delete, and one where both are handled at once. When two records join, try each one checked first. (#151, #155, #164, #166, 2026-12-30)
- [timing] Before reporting that something wasn't sent, check what an earlier try already sent. A retry with nobody left to message looked the same as having nobody to message at all. (#152, 2026-12-30)
- [timing] [database] Put a check that guards a write inside the write's own SQL, or save what it depends on first. Check every row the write relies on, not only the one it removes. A delivery handled at the same moment slipped in between the lookup and the delete, two new records both took the same deleted one's place, a Reminder went out for a Shift folded into another during its check, a fold went ahead after a newer edit had outdated the delete behind it, or into a Shift deleted meanwhile, and an edit saved to a Shift folded away since its lookup put the empty Shift back. When you reuse a guarded write, add the new caller's guard to it, and look up again when it refuses: skipping instead sent a replacement edited meanwhile a second Reminder. That goes for a lookup that finds nothing, too: a break saved just before its clock-out was never matched to its Shift, so find the row inside the batch that writes. To claim something, use one `UPDATE ... RETURNING`, and test it with `Promise.all`. In a test, `beforeDelete`, `beforeFold`, `beforeRecord`, `beforeBreak` and `beforeSegmentDelete` in `test/worker/harness.ts` and `stallNext` in the fake set these up. (#151, #164, #166, #167, #173, #189, #190, #195, 2026-12-31)
- [timing] When a problem pauses some work, test that closing and deleting still happen meanwhile. Pausing Reminder Tasks while the form was gone also left ticked ones open. (#150, 2026-12-30)
- [database] A query with `deleted_at IS NULL` skips Shifts that may be restored later. Ask what they'll have missed by then. Restored Shifts never learned about a switched form. (#150, #156, 2026-12-30)
- [testing] [integrations] Check how the fake Connecteam answers an error against `docs/research/fake-vs-reality.md` before trusting a passing test. The fake sent an empty list where the real one sends a 404, which hid the bug. (#150, 2026-12-30)
