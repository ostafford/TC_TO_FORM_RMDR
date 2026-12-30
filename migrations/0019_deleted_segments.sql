-- Recognise a deleted Shift restored as a record we don't know (#164).
--
-- Each finished Shift Segment that was deleted: its times, and the Shift it
-- belonged to. The Shift's own row can't tell, as its times follow the segments
-- left. `taken_by` is the new record that took the segment's place (ADR-0001), so
-- no other can. The rows go with their Shift.
CREATE TABLE deleted_segments (
  time_activity_id TEXT PRIMARY KEY,
  shift_id         TEXT NOT NULL REFERENCES shifts (id),
  start_at         INTEGER NOT NULL,
  end_at           INTEGER NOT NULL,
  taken_by         TEXT
);

CREATE INDEX deleted_segments_shift ON deleted_segments (shift_id);
