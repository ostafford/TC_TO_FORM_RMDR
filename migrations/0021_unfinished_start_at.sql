-- Move the form of a Shift never clocked out of to a replacement added after
-- the delete (#207).
--
-- The clock-in of a deleted Shift Segment that had no end, when a submission
-- already counted for its Shift. `deleted_segments` keeps only finished ones.
-- NULL: none, or deleted before this migration.
ALTER TABLE shifts ADD COLUMN unfinished_start_at INTEGER;
