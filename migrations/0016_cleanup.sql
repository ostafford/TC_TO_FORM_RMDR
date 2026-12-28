-- Delete finished records after 90 days (#145).
--
-- This migration deletes nothing. The daily cleanup does, once the code that
-- has it is deployed.
--
-- `credited_at`: when a submission was credited to the Shift. A form can be
-- credited to an old Shift while a newer one is being checked, so the credit
-- is kept 90 days too: forgotten sooner, the same form could count again.
-- Credits already stored count as made now, the safe side.
ALTER TABLE shifts ADD COLUMN credited_at INTEGER;
UPDATE shifts SET credited_at = unixepoch() WHERE credited_submission_id IS NOT NULL;

-- The work list leaves out deleted Shifts. They keep their `due_at`, so one
-- that's recreated (a geofence approval) carries on where it was, but the
-- cron no longer reads every one of them each minute.
DROP INDEX shifts_due;
CREATE INDEX shifts_due ON shifts (due_at) WHERE due_at IS NOT NULL AND deleted_at IS NULL;

-- Finding a Shift's segments and send claims, to delete them with it.
CREATE INDEX shift_segments_shift ON shift_segments (shift_id);
CREATE INDEX send_claims_shift ON send_claims (shift_id);
