-- Count a form submitted while its Shift was deleted (#162).
--
-- When a deleted Shift was last recorded again. Restored after its Grace
-- Period, it accepts a submission made up to then. NULL: never deleted, or
-- restored before this migration.
ALTER TABLE shifts ADD COLUMN restored_at INTEGER;
