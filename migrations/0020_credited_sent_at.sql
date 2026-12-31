-- Move the form of a Shift never clocked out of to its replacement (#196).
--
-- When the submission credited to a Shift was sent, which can be long before
-- `credited_at`. NULL: none ever credited, or credited before this migration.
ALTER TABLE shifts ADD COLUMN credited_sent_at INTEGER;
