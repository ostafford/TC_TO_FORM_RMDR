-- Move the form of a Shift never clocked out of to a replacement added after
-- the delete (#207).
--
-- The clock-in of a deleted Shift Segment that had no end, when a submission
-- already counted for its Shift. `deleted_segments` keeps only finished ones.
-- NULL: none, deleted before this migration, or its finished replacement was
-- deleted too, whose own times count instead.
ALTER TABLE shifts ADD COLUMN unfinished_start_at INTEGER;
