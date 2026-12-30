-- Remember deletes, so a delivery older than one can't bring the record back (#151).
--
-- Each Shift Segment or manual break a delete delivery named, whether or not
-- we knew it, with the latest such delivery's `eventTimestamp`. A delivery for
-- the record older than that is ignored: one that failed (5xx, so never stored
-- or de-duplicated) and that Connecteam re-sends after the delete would
-- otherwise record it again. A newer one, or a sweep write (no event time),
-- still counts. The daily cleanup removes each after 90 days (#145).
CREATE TABLE deleted_records (
  time_activity_id TEXT PRIMARY KEY,
  event_at         INTEGER NOT NULL
);
