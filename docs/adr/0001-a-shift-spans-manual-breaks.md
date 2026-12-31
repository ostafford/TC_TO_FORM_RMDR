# A Shift spans manual breaks

Connecteam ends the open record when a manual break starts and opens a new one, with a new id, when the worker resumes (tested live 2026-10-18). We define a **Shift** as the whole working stretch instead: Shift Segments that meet a manual break exactly at both ends count as one Shift. So a worker who takes lunch owes one Compliance Form, and gets no Reminder during the break. A Shift that ends in a break with no resume ends at the break's end, so the break doesn't use up the Grace Period.

## Considered Options

- **Each Connecteam record is a Shift**: simplest to build, but it asks for two forms on an ordinary day and can send a Reminder mid-lunch.
- **Join records separated by any gap under N minutes**: catches manual re-clock-ins, but it delays every Reminder by N and merges genuine split shifts (morning plus evening). Rejected for guessing; the break is Connecteam's own explicit signal.

## Consequences

The join is by timestamps only: nothing in the data links a break to its Shift Segments by id. A break an admin adds later splits a finished record into new ids, so the state must map those back to the Shift already checked rather than start a second check.

The webhook announces a break only through ordinary events (tested live 2026-10-21, #23). Starting one sends the segment's plain `clock_out`, indistinguishable from a real clock-out, then a `clock_in` with `activityType: "manual_break"`. So the integration records `manual_break` deliveries and re-decides a Shift's end after each one, rather than trusting the first `clock_out`. A break an admin adds later sends only the split's `admin_edit` and `admin_add`, nothing for the break, so a new record starting inside a Shift already checked maps back to it by time.

A deleted Shift can also be restored as records with new ids, with corrected times or one part at a time (#164). A new record takes the place of the deleted Shift Segment it overlaps most, if that covers at least half of the new record: nobody works two Shifts at once, and a smaller overlap is more likely another Shift whose times run over slightly. Each deleted segment's place is taken once.

The new record can also arrive before the old one's delete (#167). If the old Shift was already checked, or too late to be, deleted or not, the new record maps to it at once if at least half of it falls within the times that Shift covers now, first clock-in to end, not only when it starts inside them: an Admin may add the new record minutes before deleting the old one, and a cron run in between would send a second Reminder. If the old Shift wasn't checked yet, the two stay apart until the delete arrives, as either may be a Shift of its own. The delete then folds in the new record that overlaps the deleted one most, if it has ended and at least half of it falls within the times the old Shift covers. The whole Shift counts, not only the deleted part, as one record can replace a morning and an afternoon. One still open keeps its own check, as its end could show it's a different Shift. If both were checked by then, they stay two, but a form credited to the old Shift counts for the new one once the old one's last part is deleted (#187): the employee sent it for that work. The same half rule decides which Shift that is, so a different Shift the same day never takes it.

One deleted record can come back as two, around a break added meanwhile, and the later part may be checked before the earlier one arrives (#166). So two Shifts that meet a break are joined whichever was checked first, and the one already checked is kept: the Shift gets one check. A Shift whose Reminder may have gone out counts as checked. If both were checked before they met, they stay two.

Being too late to check isn't final either (#169). Each part added the next day is known on its own first, and a morning can be over 24 hours old when the whole Shift isn't. So whether a Shift is too late is decided again each time its segments or breaks change, from its end then and from when its first part was known. That stops 24 hours after the Shift was first known, so an edit weeks later never sends a Reminder for an old Shift. This replaces an earlier rule that kept a later part apart when that part was too late to check. The rule kept the join from costing the earlier part its check, which it no longer does.
