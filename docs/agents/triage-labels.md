# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

Two more of this repo's own, outside the five roles:

- `someday`: a real problem that's unlikely in real use. It counts as triaged, so nobody triages it again. After 14 days a factory run builds it, joins it to another or closes it.
- `Priority: High`: a merged pull request caused it, so a run takes it first.

A `ready-for-human` issue says what it needs on the first line of a comment: "Stuck: needs a grill me.", "Stuck: needs a wayfinder." or "Stuck: needs a test by hand." Okky answers in a comment on the issue, and the next run takes it from there.

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
