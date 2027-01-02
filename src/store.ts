/**
 * The D1 work list (ADR-0002, migrations/0001_init.sql). All times are Unix
 * seconds.
 */
import type { FormSubmission, TimeActivity } from "./connecteam/types.js";
import type { CreditCandidate } from "./crediting/choose.js";
import type { AlertCondition, GoneSetting, SendKind } from "./messages/failureAlert.js";

/**
 * open: no end yet, or on a manual break. grace: waiting for the Grace Period to end. submitted: a
 * submission was found in time. reminded: the Reminder went out; the
 * escalation point is due. escalated: the Escalation went out. too_late: first
 * known more than 24 hours after it ended, so not checked unless a later end arrives soon after (#169).
 */
export type ShiftStatus = "open" | "grace" | "submitted" | "reminded" | "escalated" | "too_late";

export interface ShiftRow {
  id: string;
  userId: number;
  startAt: number;
  startTz: string;
  endAt: number | null;
  formIds: number[];
  graceEndsAt: number | null;
  /** When it was last restored after a delete, or `null` (#162). */
  restoredAt: number | null;
  status: ShiftStatus;
  /** `null` before the Reminder, and when it was given up on (#33): never sent, or unconfirmed. */
  remindedAt: number | null;
  /** The due step's failures in a row (#33). */
  attempts: number;
  /** When the first of those failures happened, or `null`. */
  failingSince: number | null;
  /** Its Escalation is held for Quiet Hours, to go out in the Escalation Summary (#29). */
  held: boolean;
  /** The Scheduled Shift's id, or `null` for none (#24). */
  schedulerShiftId: string | null;
  /** Treated as ended at its Scheduled Shift's planned end (`endAt`), being still open then (#24). */
  endedBySchedule: boolean;
}

/** A manual break, as the `time_activity` webhook sends it (#23), or as the sweep reads it (#32). */
export interface BreakWrite {
  eventType: string;
  userId: number;
  /** The delivery's `eventTimestamp`; absent for a sweep write, which always applies (#83). */
  eventAt?: number | null;
  activity: TimeActivity;
}

export interface SegmentWrite {
  eventType: string;
  userId: number;
  timeClockId: number | null;
  /** The delivery's `eventTimestamp`; absent for a sweep write, which always applies (#83). */
  eventAt?: number | null;
  activity: TimeActivity;
}

/** A delete delivery for a Shift Segment or a manual break: it names the record only. */
export interface RecordDelete {
  timeActivityId: string;
  /** The delivery's `eventTimestamp`: an older delivery for the record is ignored (#151), and so is this delete after a newer one (#155). */
  eventAt: number | null;
}

/** How long a cron run holds the Shifts it took. Longer than any one run. */
const LEASE_SECONDS = 5 * 60;

/** The statuses of a Shift not yet checked. */
const UNCHECKED = "'open', 'grace'";

/** The statuses of a Shift no check was made for: its times, and whether it's too late, still follow its segments and breaks (#169). */
const RETIMED = `${UNCHECKED}, 'too_late'`;

/**
 * An upsert's guard: the write is no older than the last delivery applied to
 * the record (#83). A sweep write, or a record no delivery has stamped, passes.
 */
const NOT_OLDER = (table: string) => `excluded.event_at IS NULL OR ${table}.event_at IS NULL OR excluded.event_at >= ${table}.event_at`;

/**
 * A write's guard: its record wasn't deleted by a delivery newer than the
 * write (#151). `id` and `eventAt` are the write's parameters. A sweep write,
 * with no event time, passes.
 */
const NOT_DELETED_SINCE = (id: string, eventAt: string) =>
  `NOT EXISTS (SELECT 1 FROM deleted_records WHERE time_activity_id = ${id} AND event_at > ${eventAt})`;

/**
 * A delete's guard: the record's last delivery is no newer than the delete
 * (#155). `eventAt` is the delete's parameter. A delete with no event time, or
 * a record no delivery has stamped, passes.
 */
const NOT_EDITED_SINCE = (eventAt: string) => `(${eventAt} IS NULL OR event_at IS NULL OR event_at <= ${eventAt})`;

/** How long the times `start` to `end` overlap a row's; negative when they don't meet. */
const OVERLAP = (start: string, end: string, row: string) => `(MIN(${row}.end_at, ${end}) - MAX(${row}.start_at, ${start}))`;

/** Whether at least half of the times `start` to `end` fall within a row's (#164). */
const MOSTLY_WITHIN = (start: string, end: string, row: string) =>
  `(${OVERLAP(start, end, row)} > 0 AND ${OVERLAP(start, end, row)} * 2 >= ${end} - ${start})`;

/** Whether at least half of a Shift Segment's row falls within another's; one with no end counts by its clock-in alone. */
const SEGMENT_MOSTLY_WITHIN = (segment: string, row: string) =>
  MOSTLY_WITHIN(`${segment}.start_at`, `COALESCE(${segment}.end_at, ${segment}.start_at + 1)`, row);

/**
 * The times each of a user's Shifts covers now, breaks included: from its
 * segments, as an edit after its check doesn't change its own row. An open
 * segment ends where its Shift was treated as ending. A deleted Shift has only its row.
 */
const COVERED = (userId: string) =>
  `(SELECT id, MIN(start_at) AS start_at, MAX(end_at) AS end_at FROM (
      SELECT c.id, cs.start_at, COALESCE(cs.end_at, c.end_at) AS end_at
      FROM shifts c JOIN shift_segments cs ON cs.shift_id = c.id WHERE c.user_id = ${userId}
      UNION ALL
      SELECT id, start_at, end_at FROM shifts WHERE user_id = ${userId} AND deleted_at IS NOT NULL
    ) GROUP BY id)`;

/**
 * Whether a Shift can be folded into another: no check was made for it, and no
 * Reminder is claimed, so none may have gone out. `id` is an SQL value.
 */
const FOLDABLE = (id: string) =>
  `(EXISTS (SELECT 1 FROM shifts u WHERE u.id = ${id} AND u.status IN (${RETIMED}) AND u.credited_submission_id IS NULL AND u.deleted_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM send_claims WHERE claim_key = 'reminder:' || ${id}))`;

/**
 * A Shift Segment write's guard: the Shift looked up for it is still the one to
 * save it to. Another delivery may have folded that Shift away since, or saved
 * the segment to another (#173). A Shift named after the segment itself may be
 * new. `shiftId` and `id` are the write's parameters.
 */
const STILL_ITS_SHIFT = (shiftId: string, id: string) =>
  `((${shiftId} = ${id} OR EXISTS (SELECT 1 FROM shifts WHERE id = ${shiftId}))
    AND NOT EXISTS (SELECT 1 FROM shift_segments WHERE time_activity_id = ${id} AND shift_id != ${shiftId}))`;

/** Whose manual break it is, and where it started when looked up. */
interface BreakStart {
  user_id: number;
  start_at: number;
}

/** Whether a manual break starts where it did when looked up; `start` is `NULL` for one not recorded then (#201). Both are parameters. */
const STILL_STARTS_AT = (id: string, start: string) => `(SELECT start_at FROM manual_breaks WHERE time_activity_id = ${id}) IS ${start}`;

/** How far apart a Shift Segment and a manual break may be recorded and still meet, either way: Connecteam's own records can be a second apart (#227). */
const BREAK_GAP_SECONDS = 5;

/** Whether two times, SQL values, are within {@link BREAK_GAP_SECONDS}. An index on `time` can serve it. */
const NEAR = (time: string, other: string) => `${time} BETWEEN ${other} - ${BREAK_GAP_SECONDS} AND ${other} + ${BREAK_GAP_SECONDS}`;

/**
 * Whether a Shift Segment and a manual break meet, `first` ending where `second`
 * starts (ADR-0001). Both are rows with a start and an end. `second` must also
 * start and end no earlier than `first`, so one only seconds long can't meet the wrong side.
 */
const MEETS = (first: string, second: string) =>
  `(${NEAR(`${second}.start_at`, `${first}.end_at`)}
    AND ${first}.start_at <= ${second}.start_at AND (${second}.end_at IS NULL OR ${first}.end_at <= ${second}.end_at))`;

/** When the manual break a Shift Segment ran into started, or `NULL` for none: the closest that {@link MEETS} it, or the later of two as close. */
const BREAK_AFTER = (userId: string, segment: string) =>
  `(SELECT met.start_at FROM manual_breaks met WHERE met.user_id = ${userId} AND ${MEETS(segment, "met")}
    ORDER BY ABS(met.start_at - ${segment}.end_at), met.start_at DESC LIMIT 1)`;

/** The user's Shifts a manual break starting at `at` may be the end of: two, while a record and its replacement are both there (#202). `userId` and `at` are parameters. */
const SHIFTS_ENDING_NEAR = (userId: string, at: string) =>
  `(SELECT ending.shift_id FROM shift_segments ending JOIN shifts owner ON owner.id = ending.shift_id
    WHERE owner.user_id = ${userId} AND ${NEAR("ending.end_at", at)})`;

/**
 * How long after the clock-in of a segment never clocked out of its replacement
 * may begin, when the delete came first (#207) or the form was sent before that
 * clock-in (#208). See ADR-0001.
 */
const REPLACEMENT_START_SECONDS = 60 * 60;

/**
 * Whether a Shift, `worked`, replaces a segment never clocked out of (#196,
 * ADR-0001). With no end to compare, it goes by its clock-in, `open.start_at`,
 * and by when the form was sent, `sentAt`: the segment lasted at least until
 * then. A form sent before that clock-in, earlier in its Shift, doesn't tell how
 * long it lasted, so the replacement must begin soon after it (#208).
 * `shiftStart` is the first clock-in of the segment's Shift.
 */
const REPLACES_OPEN = (worked: string, open: string, shiftStart: string, sentAt: string) =>
  `(${open}.end_at IS NULL AND ${worked}.end_at > ${open}.start_at
    AND IIF(${sentAt} < ${open}.start_at, ${worked}.start_at - ${open}.start_at <= ${REPLACEMENT_START_SECONDS}, ${worked}.start_at <= ${sentAt})
    AND ${worked}.start_at - ${open}.start_at <= ${worked}.end_at - ${worked}.start_at
    AND ${shiftStart} - ${worked}.start_at <= ${worked}.end_at - ${shiftStart})`;

/** How many times a Shift Segment's Shift, its replacement or a manual break is looked up again: each means another delivery changed it meanwhile (#173, #190, #195, #201). */
const MAX_LOOKUPS = 10;

/** How many merges one write may make across breaks: a Shift with this many breaks resumed out of order. */
const MAX_JOINS = 10;

/** The statuses of a Shift with its own steps all done: what the cleanup may remove (#145). */
const FINISHED = "'submitted', 'escalated', 'too_late'";

/** The statuses of a Shift that still needs a form. */
const NEEDS_FORM = "'open', 'grace', 'reminded', 'escalated'";

/** What an `UPDATE shifts` sets once a submission counts for the Shift: nothing more is due. */
const SUBMITTED = "status = 'submitted', due_at = NULL, lease_until = NULL, attempts = 0, failing_since = NULL, held = 0";

/** Marks a submission's id while its credit moves, as no two Shifts may hold the same one. Never seen outside its batch. */
const MOVING = "moving:";

/** Open Reminder Tasks are re-checked this often after the Escalation. */
export const TASK_RECHECK_SECONDS = 60 * 60;

/** A Reminder Task still open this long after its Shift ended is deleted. */
export const TASK_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/**
 * When an open Shift with a Scheduled Shift is next checked against it (#24):
 * at its planned end once read, at once until then. Used only in an
 * `UPDATE shifts`.
 */
const SCHEDULE_CHECK_DUE = `CASE WHEN shifts.scheduler_shift_id IS NOT NULL THEN COALESCE(shifts.scheduled_end_at, shifts.created_at) END`;

/** A Reminder Task with a step still to do: not created yet, or open. */
const TASK_ACTIVE = "'pending', 'open'";

/**
 * An open Reminder Task's next step, read from its Shift as it is when the row
 * is written (`?1` is now, `?2` the Shift's id), so a credit, delete, tick or
 * Escalation that lands mid-step is never overwritten: at once if the Shift was
 * credited or deleted or the task ticked, hourly once escalated, otherwise the
 * 7-day deletion. Used only in an `UPDATE reminder_tasks`.
 */
const TASK_NEXT_DUE = `(SELECT CASE
    WHEN s.deleted_at IS NOT NULL OR s.status = 'submitted' OR reminder_tasks.tick = 'ticked' THEN ?1
    WHEN s.status = 'escalated' THEN MIN(?1 + ${TASK_RECHECK_SECONDS}, s.end_at + ${TASK_LIFETIME_SECONDS})
    ELSE s.end_at + ${TASK_LIFETIME_SECONDS} END
  FROM shifts s WHERE s.id = ?2)`;

export interface ReminderTaskRow {
  shiftId: string;
  boardId: string;
  /** `null` until created; then its id and the fields the close `PUT` sends again. */
  task: { id: string; title: string; userIds: number[]; description: string } | null;
  /** ticked: the employee ticked it without submitting, and reopening it is due. reopened: done once. */
  tick: "ticked" | "reopened" | null;
  /** The task's Shift as it is now, deleted or not. */
  shift: ShiftRow & { deleted: boolean };
  /** The task's due step's failures in a row, and when the first happened (#33). */
  attempts: number;
  failingSince: number | null;
}

/** A send claim held this long belongs to a run that died mid-send or a send that got no answer: it's never retried (ADR-0002, #33). */
export const STUCK_CLAIM_SECONDS = 10 * 60;

/** The state of a send's claim. stuck: claimed more than {@link STUCK_CLAIM_SECONDS} ago and never done. */
export type SendState = "claimed" | "stuck" | "done" | null;

export type { SendKind };

/**
 * A send given up on (#33): it kept failing for about an hour (`failed`), or
 * its claim was stuck (`unconfirmed`: its run died mid-send or it got no
 * answer, so it may have gone out), or it was more than an hour overdue when
 * a block lifted (`skipped`, #34), or it was an Escalation with no recipients
 * (`skipped` too, #152).
 */
export interface Undelivered {
  /** `<kind>:<shiftId>`: one per send and Shift. */
  sendKey: string;
  kind: SendKind;
  /** The employee the send was for, or about. */
  userId: number;
  /** Their full name, or blank when it wasn't known. */
  name: string;
  shiftStart: number;
  shiftTz: string;
  outcome: "failed" | "unconfirmed" | "skipped";
  /** The condition whose all clear lists it: `messages`, `recipients`, or the block it was skipped after. */
  alert: AlertCondition;
  /** The last failure's HTTP status; `null` for a timeout, a stuck claim or a skip. */
  status: number | null;
  failingSince: number;
  givenUpAt: number;
}

/**
 * What stops work until the client fixes it (#34): a rejected API key, or a
 * Compliance Form, custom publisher or task board that's gone.
 */
export type Block = "key" | GoneSetting;

export interface BlockRow {
  block: Block;
  since: number;
  /** The setting's value when it was found gone; `null` for the key. */
  setting: string | null;
  checkedAt: number;
}

export type { AlertCondition };

/**
 * Small values the Worker keeps (worker_state): the sweep's (#32), when its
 * reads started failing and the last failure's status (#33), the daily
 * allowance left (#34), the Compliance Form last seen (#30), when the
 * cleanup is next due (#145), and when an Escalation last had a recipient
 * (#152).
 */
export type StateKey =
  | "clocks_listed_at"
  | "day_limit"
  | "read_failing_since"
  | "read_failing_status"
  | "day_remaining"
  | "compliance_form_id"
  | "cleanup_due_at"
  | "escalation_had_recipient_at";

/** What the lost-webhook alert reads (#34). */
export interface WebhookHealth {
  /**
   * When the last clock-out webhook delivery was handled, or `null` for never
   * (#81): a form or task delivery doesn't say clock-outs are arriving. One
   * refused for incomplete settings doesn't count, but no alert runs then.
   */
  lastDelivery: number | null;
  /**
   * Shifts the sweep found a segment of that no webhook told us of, in the
   * window (#85): a Shift with breaks counts once, however many segments.
   */
  missed: number;
  /** When the first Shift was recorded: how long the Deployment has been watching. */
  watchingSince: number | null;
}

/** Which webhook a delivery came by, as its Connecteam feature type (#81). */
export type DeliveryWebhook = "time_activity" | "forms" | "tasks";

/** The clock-outs webhook: the only one the lost-webhook alert counts (#81). */
const CLOCK_OUTS: DeliveryWebhook = "time_activity";

/** A webhook delivery as it's recorded, keyed for de-duplication (#86). */
export interface DeliveryRecord {
  webhook: DeliveryWebhook;
  dedupeKey: string;
  eventType: string;
  userId: number | null;
}

/** How many of each record a cleanup deleted (#145). */
export interface CleanupCounts {
  shifts: number;
  deliveries: number;
  breaks: number;
  /** Remembered deletes (#151). */
  deletes: number;
  finds: number;
  undelivered: number;
}

/** A Shift first known more than this long after its recorded end is too late to check, and stays so this long after it was first known (#169). */
export const BACKFILL_CUTOFF_SECONDS = 24 * 60 * 60;

/** How long finished records are kept (#145). Fixed for every Deployment, not a setting. */
export const RETENTION_SECONDS = 90 * 24 * 60 * 60;

export class WorkList {
  constructor(private readonly db: D1Database) {}

  /** Whether a delivery with this key was already handled: Connecteam sent it again (#86). */
  async seen(dedupeKey: string): Promise<boolean> {
    const r = await this.db.prepare("SELECT 1 FROM webhook_deliveries WHERE dedupe_key = ?").bind(dedupeKey).first();
    return r !== null;
  }

  /**
   * Record a webhook delivery, for de-duplication and last-seen. Only once
   * it's fully handled, so Connecteam's retry of one that failed still counts.
   * It isn't in the same batch as the delivery's own writes: those are safe
   * to repeat, so a crash between the two only means a repeat is handled again.
   */
  async recordDelivery(d: DeliveryRecord, now: number): Promise<void> {
    await this.db
      .prepare("INSERT OR IGNORE INTO webhook_deliveries (dedupe_key, webhook, event_type, user_id, received_at) VALUES (?, ?, ?, ?, ?)")
      .bind(d.dedupeKey, d.webhook, d.eventType, d.userId, now)
      .run();
  }

  /**
   * Record a Shift Segment from any saved-record event (#22): a clock-in, a
   * clock-out of any kind, an admin add or edit, or an approved request. One
   * atomic batch, and safe to repeat.
   *
   * - The segment maps to its Shift by id. An unknown id with the same user and
   *   first clock-in as a known Shift is that Shift recreated under a new id (a
   *   geofence approval deletes and recreates the record), and maps back to it.
   *   So does an unknown id starting inside a Shift already checked, or too late to be: a break an
   *   Admin added later split the record, and nothing announces the break
   *   itself (tested live 2026-10-21, #23). So does one mostly within such a
   *   Shift: its replacement, sent before the old record's delete (#167). So
   *   does one that takes the place of a deleted segment
   *   ({@link #takeDeletedPlace}, #164).
   * - A segment resuming from a manual break joins the Shift the break started
   *   from (ADR-0001), whichever arrives first.
   * - The segment's times are saved as sent, so an edit replaces them, unless
   *   the delivery is older than the last one applied (#83). A sweep write
   *   always applies.
   * - A delivery older than its record's delete changes nothing (#151): a late
   *   clock-out doesn't bring back a deleted Shift. Each statement that could
   *   bring it back checks this itself, so a delete landing meanwhile is seen.
   * - If its Shift is folded into another between the lookup and the save,
   *   the segment isn't saved and the lookup runs again (#173).
   * - A Shift no check was made for (`open`, `grace` or `too_late`) takes its times from its
   *   segments and breaks, and once it has an end, its Grace Period is timed
   *   from that end. An edit before the check moves the Grace Period with it.
   * - A Shift already checked (`submitted`, `reminded`, `escalated`) keeps its
   *   status and schedule: an edit never starts a second check.
   * - A Shift first known more than 24 hours after its recorded end is
   *   `too_late` and not checked (a fixed rule, not a setting), unless a later
   *   end it was known in time for arrives soon after (#169). So is one
   *   first known more than 90 days after it started, with or without an end:
   *   it's most likely a Shift the cleanup has removed (#145), and left open it
   *   would take the user's next submission.
   */
  async recordSegment(w: SegmentWrite, opts: { formIds: number[]; gracePeriodMinutes: number; now: number }): Promise<void> {
    const graceSeconds = opts.gracePeriodMinutes * 60;
    for (let i = 0; !(await this.#saveSegment(w, { ...opts, graceSeconds })); i++) {
      // Failing the delivery makes Connecteam send it again.
      if (i === MAX_LOOKUPS) throw new Error("a Shift Segment's Shift kept changing while it was saved");
    }
    await this.#joinAcrossBreaks(w.userId, graceSeconds, opts.now);
    await this.#creditReplacements(w.userId, opts.now);
  }

  /** Look up a segment's Shift and save it there. `false`, with the segment not saved, when that stopped being its Shift in between. */
  async #saveSegment(w: SegmentWrite, opts: { formIds: number[]; graceSeconds: number; now: number }): Promise<boolean> {
    const a = w.activity;
    const known = await this.db
      .prepare(
        `SELECT shift_id AS id, 0 AS rank FROM shift_segments WHERE time_activity_id = ?1
         UNION ALL
         SELECT id, 1 AS rank FROM shifts WHERE user_id = ?2 AND start_at = ?3
         UNION ALL
         SELECT id, 2 AS rank FROM shifts
         WHERE user_id = ?2 AND status NOT IN (${UNCHECKED}) AND start_at < ?3 AND ?3 < end_at
         UNION ALL
         SELECT s.id, 3 AS rank FROM shifts s JOIN ${COVERED("?2")} covered ON covered.id = s.id
         WHERE s.status NOT IN (${UNCHECKED}) AND ${MOSTLY_WITHIN("?3", "?4", "covered")}
         ORDER BY rank LIMIT 1`,
      )
      .bind(a.id, w.userId, a.start.timestamp, a.end?.timestamp ?? a.start.timestamp + 1)
      .first<{ id: string; rank: number }>();
    const endAt = a.end?.timestamp ?? null;
    const alreadyRecorded = known?.rank === 0;
    const restored = alreadyRecorded ? null : await this.#takeDeletedPlace(w, known?.id ?? null);
    const shiftId = known?.id ?? restored ?? a.id;
    const eventAt = w.eventAt ?? null;

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO shifts (id, user_id, time_clock_id, start_at, start_tz, scheduler_shift_id, form_ids, status, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8 WHERE ${NOT_DELETED_SINCE("?9", "?10")} AND ${STILL_ITS_SHIFT("?1", "?9")}
           ON CONFLICT (id) DO NOTHING`,
        )
        .bind(
          shiftId,
          w.userId,
          w.timeClockId,
          a.start.timestamp,
          a.start.timezone,
          a.schedulerShiftId ?? null,
          JSON.stringify(opts.formIds),
          opts.now,
          a.id,
          eventAt,
        ),
      // A saved record means the Shift exists again, if a delete no newer than it got there first.
      this.db
        .prepare(
          `UPDATE shifts SET deleted_at = NULL, restored_at = ?4
           WHERE id = ?1 AND deleted_at IS NOT NULL AND ${NOT_DELETED_SINCE("?2", "?3")} AND ${STILL_ITS_SHIFT("?1", "?2")}`,
        )
        .bind(shiftId, a.id, eventAt, opts.now),
      // A later segment can carry the Scheduled Shift's id the first didn't (#24).
      this.db
        .prepare(
          `UPDATE shifts SET scheduler_shift_id = COALESCE(scheduler_shift_id, ?4)
           WHERE id = ?1 AND ${NOT_DELETED_SINCE("?2", "?3")} AND ${STILL_ITS_SHIFT("?1", "?2")}`,
        )
        .bind(shiftId, a.id, eventAt, a.schedulerShiftId ?? null),
      this.db
        .prepare(
          `INSERT INTO shift_segments (time_activity_id, shift_id, start_at, end_at, event_at)
           SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${NOT_DELETED_SINCE("?1", "?5")} AND ${STILL_ITS_SHIFT("?2", "?1")}
           ON CONFLICT (time_activity_id) DO UPDATE SET
             start_at = excluded.start_at, end_at = COALESCE(excluded.end_at, shift_segments.end_at),
             event_at = COALESCE(excluded.event_at, shift_segments.event_at)
           WHERE ${NOT_OLDER("shift_segments")}`,
        )
        .bind(a.id, shiftId, a.start.timestamp, endAt, eventAt),
      ...this.#refreshTimes(shiftId, opts.graceSeconds, opts.now),
      // Nothing above can turn this from false to true.
      this.db.prepare(`SELECT ${STILL_ITS_SHIFT("?1", "?2")} AS saved`).bind(shiftId, a.id),
    ]);
    return (results.at(-1)!.results[0] as { saved: number }).saved === 1;
  }

  /**
   * Give a new record the place of the user's deleted Shift Segment it stands in
   * for (#164), and return that segment's Shift, or `null` for none: the same
   * id, or else the one it overlaps most, by at least half of the new record
   * (ADR-0001). A record with no end counts by its clock-in alone. With
   * `shiftId`, only that Shift's segments count.
   *
   * One statement, so two records handled at the same moment can't take the same
   * place. The place is marked, not removed, so a retry of the record finds it again.
   */
  async #takeDeletedPlace(w: SegmentWrite, shiftId: string | null): Promise<string | null> {
    const { id, start, end } = w.activity;
    const r = await this.db
      .prepare(
        `UPDATE deleted_segments SET taken_by = ?2
         WHERE ${NOT_DELETED_SINCE("?2", "?5")} AND time_activity_id = (
           SELECT d.time_activity_id FROM deleted_segments d JOIN shifts s ON s.id = d.shift_id
           WHERE s.user_id = ?1 AND (?6 IS NULL OR s.id = ?6) AND (d.taken_by IS NULL OR d.taken_by = ?2)
             AND (d.time_activity_id = ?2 OR ${MOSTLY_WITHIN("?3", "?4", "d")})
           ORDER BY d.taken_by IS NOT NULL DESC, d.time_activity_id = ?2 DESC, ${OVERLAP("?3", "?4", "d")} DESC LIMIT 1)
         RETURNING shift_id`,
      )
      .bind(w.userId, id, start.timestamp, end?.timestamp ?? start.timestamp + 1, w.eventAt ?? null, shiftId)
      .first<{ shift_id: string }>();
    return r?.shift_id ?? null;
  }

  /**
   * Record a manual break (#23): started, ended, added or edited. A Shift
   * whose last segment ran into it stays open while it's open, and ends at its end if no segment resumes there (ADR-0001). When its
   * start moves, so do the times of any Shift it started from before (#201). A
   * delivery older than the last one applied (#83), or than the break's delete
   * (#151), is ignored. One atomic batch, and safe to repeat.
   */
  async recordBreak(w: BreakWrite, opts: { gracePeriodMinutes: number; now: number }): Promise<void> {
    const a = w.activity;
    const graceSeconds = opts.gracePeriodMinutes * 60;
    await this.#changeBreak(a.id, (was) => [
      this.db
        .prepare(
          `INSERT INTO manual_breaks (time_activity_id, user_id, start_at, end_at, event_at)
           SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${NOT_DELETED_SINCE("?1", "?5")} AND ${STILL_STARTS_AT("?1", "?6")}
           ON CONFLICT (time_activity_id) DO UPDATE SET
             start_at = excluded.start_at, end_at = COALESCE(excluded.end_at, manual_breaks.end_at),
             event_at = COALESCE(excluded.event_at, manual_breaks.event_at)
           WHERE ${NOT_OLDER("manual_breaks")}`,
        )
        .bind(a.id, w.userId, a.start.timestamp, a.end?.timestamp ?? null, w.eventAt ?? null, was?.start_at ?? null),
      ...this.#refreshTimes({ userId: w.userId, endingNear: a.start.timestamp }, graceSeconds, opts.now),
      ...(was && was.start_at !== a.start.timestamp
        ? this.#refreshTimes({ userId: was.user_id, endingNear: was.start_at }, graceSeconds, opts.now)
        : []),
    ]);
    await this.#joinAcrossBreaks(w.userId, graceSeconds, opts.now);
    await this.#creditReplacements(w.userId, opts.now);
  }

  /**
   * A manual break was deleted: any Shift it started from no longer runs
   * through it, and may run into another a few seconds away, so it's joined
   * across that one (#227). A break never recorded changes no Shift, but its delete is
   * remembered (#151). A delete older than the break's last delivery changes
   * no Shift either (#155).
   */
  async deleteBreak(d: RecordDelete, opts: { gracePeriodMinutes: number; now: number }): Promise<void> {
    await this.#rememberDelete(d);
    const graceSeconds = opts.gracePeriodMinutes * 60;
    const was = await this.#changeBreak(d.timeActivityId, (was) => [
      this.db
        .prepare(`DELETE FROM manual_breaks WHERE time_activity_id = ?1 AND ${NOT_EDITED_SINCE("?2")} AND ${STILL_STARTS_AT("?1", "?3")}`)
        .bind(d.timeActivityId, d.eventAt, was?.start_at ?? null),
      ...(was ? this.#refreshTimes({ userId: was.user_id, endingNear: was.start_at }, graceSeconds, opts.now) : []),
    ]);
    if (!was) return;
    await this.#joinAcrossBreaks(was.user_id, graceSeconds, opts.now);
    await this.#creditReplacements(was.user_id, opts.now);
  }

  /**
   * Change a manual break in one atomic batch, given the break as it was, or
   * `null` for one not recorded. Any Shift it started from is found by that old
   * start, so `change` must do nothing unless the break {@link STILL_STARTS_AT}
   * it. If another delivery moved it in between, both run again (#201).
   * Returns the break as it was.
   */
  async #changeBreak(id: string, change: (was: BreakStart | null) => D1PreparedStatement[]): Promise<BreakStart | null> {
    for (let i = 0; i <= MAX_LOOKUPS; i++) {
      const { was, changed } = await this.#tryChangeBreak(id, change);
      if (changed) return was;
    }
    // Failing the delivery makes Connecteam send it again.
    throw new Error("a manual break kept moving while it was changed");
  }

  /** Look up a manual break and change it. Not `changed`, with nothing saved, when it moved in between. */
  async #tryChangeBreak(id: string, change: (was: BreakStart | null) => D1PreparedStatement[]): Promise<{ was: BreakStart | null; changed: boolean }> {
    const was = await this.db.prepare("SELECT user_id, start_at FROM manual_breaks WHERE time_activity_id = ?").bind(id).first<BreakStart>();
    const [r] = await this.db.batch<{ current: number }>([
      // First, as the change itself moves the start.
      this.db.prepare(`SELECT ${STILL_STARTS_AT("?1", "?2")} AS current`).bind(id, was?.start_at ?? null),
      ...change(was),
    ]);
    return { was, changed: r!.results[0]!.current === 1 };
  }

  /**
   * Remember when a record was deleted, so an older delivery for it is ignored
   * (#151). A delete with no `eventTimestamp` leaves nothing to compare with.
   *
   * Saved before the delete looks up what's recorded: an older delivery handled
   * at the same moment either lands first, and is found and deleted, or lands
   * after, and is ignored.
   */
  async #rememberDelete(d: RecordDelete): Promise<void> {
    if (d.eventAt === null) return;
    await this.db
      .prepare(
        `INSERT INTO deleted_records (time_activity_id, event_at) VALUES (?, ?)
         ON CONFLICT (time_activity_id) DO UPDATE SET event_at = MAX(excluded.event_at, deleted_records.event_at)`,
      )
      .bind(d.timeActivityId, d.eventAt)
      .run();
  }

  /**
   * Join Shifts across the user's manual breaks (ADR-0001): a Shift with a
   * segment resuming where a break ends belongs to the Shift with a segment
   * that ran into that break ({@link MEETS}). Deliveries can arrive in
   * any order, so this runs after every write. Only a {@link FOLDABLE} Shift is
   * folded, the later if both are: it has had no sends, so nothing hangs off
   * its row.
   */
  async #joinAcrossBreaks(userId: number, graceSeconds: number, now: number): Promise<void> {
    for (let i = 0; i < MAX_JOINS; i++) {
      const pair = await this.db
        .prepare(
          // Materialized, so the costly tests run only on pairs to join, and not for every segment.
          `WITH part AS MATERIALIZED (
             SELECT ss.shift_id, ss.start_at, ss.end_at FROM shifts s JOIN shift_segments ss ON ss.shift_id = s.id
             WHERE s.user_id = ?1 AND s.deleted_at IS NULL
           ), pair AS MATERIALIZED (
             SELECT before.shift_id AS earlier, after.shift_id AS later, before.end_at AS before_end, after.start_at AS after_start,
                    b.start_at, b.end_at
             FROM part before
             JOIN manual_breaks b ON b.user_id = ?1 AND b.start_at = ${BREAK_AFTER("?1", "before")}
             JOIN part after ON ${MEETS("b", "after")}
             WHERE after.shift_id != before.shift_id
           )
           SELECT IIF(fold_later, earlier, later) AS keep, IIF(fold_later, later, earlier) AS fold
           FROM (
             SELECT earlier, later, start_at AS break_at, ${FOLDABLE("pair.later")} AS fold_later, ${FOLDABLE("pair.earlier")} AS fold_earlier
             FROM pair
             -- Of segments in a row on one side of the break, only the nearest meets it: nothing joins the others to it.
             WHERE NOT EXISTS (SELECT 1 FROM part nearer WHERE ${MEETS("nearer", "pair")} AND nearer.start_at >= pair.before_end AND nearer.end_at > pair.before_end)
               AND NOT EXISTS (SELECT 1 FROM part nearer WHERE ${MEETS("pair", "nearer")} AND nearer.end_at <= pair.after_start AND nearer.start_at < pair.after_start)
           )
           WHERE fold_later OR fold_earlier
           ORDER BY break_at LIMIT 1`,
        )
        .bind(userId)
        .first<{ keep: string; fold: string }>();
      if (!pair) return;
      await this.#fold(pair, graceSeconds, now);
    }
  }

  /** Fold a {@link FOLDABLE} Shift into another of the user's: its segments move there, and its row goes. One atomic batch. With `replacing`, only if that delete still applies and the folded Shift still has those times. `false` when it wasn't folded. */
  async #fold(
    pair: { keep: string; fold: string },
    graceSeconds: number,
    now: number,
    replacing?: { deleted: RecordDelete; start: number; end: number | null },
  ): Promise<boolean> {
    // Each statement checks again, as either Shift may have changed since: a Reminder claimed, a newer edit, or the kept one gone (#189).
    const still = `${FOLDABLE("?2")}
      AND EXISTS (SELECT 1 FROM shifts WHERE id = ?1 AND deleted_at IS NULL)
      AND (?3 IS NULL OR (
        EXISTS (SELECT 1 FROM shift_segments WHERE time_activity_id = ?3 AND ${NOT_EDITED_SINCE("?4")})
        AND EXISTS (SELECT 1 FROM shifts WHERE id = ?2 AND start_at = ?5 AND end_at IS ?6)))`;
    const { deleted, start, end } = replacing ?? {};
    const values = [pair.keep, pair.fold, deleted?.timeActivityId ?? null, deleted?.eventAt ?? null, start ?? null, end ?? null];
    const [, , , folded] = await this.db.batch([
      this.db.prepare(`UPDATE shift_segments SET shift_id = ?1 WHERE shift_id = ?2 AND ${still}`).bind(...values),
      this.db.prepare(`UPDATE deleted_segments SET shift_id = ?1 WHERE shift_id = ?2 AND ${still}`).bind(...values),
      // The folded Shift may carry what the kept one lacks: the Scheduled
      // Shift's id (#24), when it was restored (#162), when the Shift was
      // first known, that it wasn't too late to check (#169), or the first
      // clock-in of a Shift already checked, so a form from then on counts (#166).
      this.db
        .prepare(
          `UPDATE shifts SET
             start_at = MIN(shifts.start_at, f.start_at),
             created_at = MIN(shifts.created_at, f.created_at),
             status = IIF(shifts.status = 'too_late' AND f.status IN (${UNCHECKED}), 'open', shifts.status),
             scheduler_shift_id = COALESCE(shifts.scheduler_shift_id, f.scheduler_shift_id),
             restored_at = MAX(COALESCE(shifts.restored_at, f.restored_at), COALESCE(f.restored_at, shifts.restored_at))
           FROM (SELECT start_at, created_at, status, scheduler_shift_id, restored_at FROM shifts WHERE id = ?2 AND ${still}) AS f
           WHERE shifts.id = ?1`,
        )
        .bind(...values),
      this.db.prepare(`DELETE FROM shifts WHERE id = ?2 AND ${still}`).bind(...values),
      ...this.#refreshTimes(pair.keep, graceSeconds, now),
    ]);
    return folded!.meta.changes > 0;
  }

  /**
   * A Shift Segment is about to be deleted: if its replacement was recorded
   * first, as a Shift of its own, fold that into the segment's Shift, so it
   * gets no second check (#167). Which Shift counts is in ADR-0001. One still
   * open, or on a break, doesn't: its end isn't known, so it may be a different
   * Shift, unless the segment ends at that same break (#202). No check was made for it, so its own row has its times.
   *
   * Before the delete, so the Shift is never left empty in between, and
   * Connecteam's retry of a delete that failed here finds the segment again.
   */
  async #foldReplacement(d: RecordDelete, graceSeconds: number, now: number): Promise<void> {
    for (let i = 0; !(await this.#tryFoldReplacement(d, graceSeconds, now)); i++) {
      // Failing the delivery makes Connecteam send it again.
      if (i === MAX_LOOKUPS) throw new Error("a deleted Shift Segment's replacement kept changing while it was folded in");
    }
  }

  /** Look up a deleted segment's replacement and fold it in, if there is one. `false` when it changed in between. */
  async #tryFoldReplacement(d: RecordDelete, graceSeconds: number, now: number): Promise<boolean> {
    // With no end, it only gets this far on the break the segment ends at too.
    const otherEnd = "COALESCE(other.end_at, gone.end_at)";
    const onSameBreak = `(SELECT last.ended AND ${BREAK_AFTER("other.user_id", "last")} = ${BREAK_AFTER("gone.user_id", "gone")}
      FROM (SELECT MAX(start_at) AS start_at, MAX(end_at) AS end_at, COUNT(*) = COUNT(end_at) AS ended FROM shift_segments WHERE shift_id = other.id) last)`;
    const pair = await this.db
      .prepare(
        `SELECT gone.shift_id AS keep, other.id AS fold, other.start_at AS start, other.end_at AS end
         FROM (SELECT ss.time_activity_id, ss.shift_id, s.user_id, ss.start_at, COALESCE(ss.end_at, s.end_at) AS end_at
               FROM shift_segments ss JOIN shifts s ON s.id = ss.shift_id
               WHERE ss.time_activity_id = ?1 AND s.deleted_at IS NULL AND ${NOT_EDITED_SINCE("?2")}) AS gone
         JOIN ${COVERED("(SELECT s.user_id FROM shift_segments ss JOIN shifts s ON s.id = ss.shift_id WHERE ss.time_activity_id = ?1)")} covered
           ON covered.id = gone.shift_id
         JOIN shifts other ON other.user_id = gone.user_id AND other.id != gone.shift_id
           AND (other.end_at IS NOT NULL OR ${onSameBreak}) AND other.ended_by_schedule = 0
         WHERE ${OVERLAP("other.start_at", otherEnd, "gone")} > 0
           AND ${MOSTLY_WITHIN("other.start_at", otherEnd, "covered")} AND ${FOLDABLE("other.id")}
           AND NOT EXISTS (SELECT 1 FROM shift_segments mate
                           WHERE mate.shift_id = gone.shift_id AND mate.time_activity_id != ?1 AND ${SEGMENT_MOSTLY_WITHIN("mate", "gone")})
         ORDER BY ${OVERLAP("other.start_at", otherEnd, "gone")} DESC LIMIT 1`,
      )
      .bind(d.timeActivityId, d.eventAt)
      .first<{ keep: string; fold: string; start: number; end: number | null }>();
    return !pair || this.#fold(pair, graceSeconds, now, { deleted: d, start: pair.start, end: pair.end });
  }

  /**
   * A Shift Segment is about to be deleted. If it's its Shift's last (#187), or
   * was never clocked out of (#196), a form credited to that Shift counts for
   * its replacement instead, if that still needs one. Which
   * Shift that is, is in ADR-0001. Part of the delete's own batch, so no edit or
   * credit can land in between.
   *
   * With no delete (`null`, so `?2` is `NULL`), it's for the Shift's segment
   * never clocked out of that was deleted earlier ({@link #creditReplacements}, #207).
   */
  #moveCredit(shiftId: string, d: RecordDelete | null, now: number): D1PreparedStatement[] {
    const moving = `user_id = (SELECT user_id FROM shifts WHERE id = ?1) AND credited_submission_id LIKE '${MOVING}%'`;
    // With the form sent before the open segment's clock-in, a different Scheduled Shift is all that tells a different Shift soon after it apart (#208).
    const otherScheduled = `(old.credited_sent_at < gone.start_at AND IFNULL(other.scheduler_shift_id != old.scheduler_shift_id, 0))`;
    // An end at or before the open segment's clock-in isn't that segment's: the form was credited before it (#208). It may be the end of the break it resumed from, seconds later (#227).
    const replacesOpen = `((old.end_at IS NULL OR old.end_at <= gone.start_at + ${BREAK_GAP_SECONDS}) AND NOT ${otherScheduled} AND ${REPLACES_OPEN("worked", "gone", "covered.start_at", "old.credited_sent_at")})`;
    const unfinished = `SELECT unfinished_start_at, NULL FROM shifts WHERE id = ?1 AND ?2 IS NULL AND unfinished_start_at IS NOT NULL`;
    // On a break begun after the old Shift's last clock-out, its own row has the end it was given, `NULL` for none: no match (#198).
    const workedEnd = `IIF(later.time_activity_id IS NULL, worked.end_at, MAX(worked.end_at, other.end_at))`;
    return [
      this.db
        .prepare(
          `UPDATE shifts SET ${SUBMITTED}, credited_submission_id = '${MOVING}' || f.submission, credited_at = f.credited_at, credited_sent_at = f.credited_sent_at
           FROM (
             SELECT other.id, old.credited_submission_id AS submission, old.credited_at, old.credited_sent_at
             FROM shifts old
             JOIN (SELECT start_at, end_at FROM shift_segments
                   WHERE shift_id = ?1 AND time_activity_id = ?2 AND ${NOT_EDITED_SINCE("?3")}
                   UNION ALL
                   ${unfinished}) gone
             JOIN (SELECT MIN(start_at) AS start_at, MAX(end_at) AS end_at FROM (
                     SELECT ss.start_at, COALESCE(ss.end_at, s.end_at) AS end_at
                     FROM shift_segments ss JOIN shifts s ON s.id = ss.shift_id WHERE ss.shift_id = ?1
                     UNION ALL
                     SELECT start_at, end_at FROM deleted_segments WHERE shift_id = ?1 AND taken_by IS NULL
                     UNION ALL
                     ${unfinished})) covered
             JOIN shifts other ON other.user_id = old.user_id AND other.status IN (${NEEDS_FORM})
               AND other.deleted_at IS NULL AND other.credited_submission_id IS NULL
             JOIN (SELECT ss.shift_id, MIN(ss.start_at) AS start_at, MAX(ss.end_at) AS end_at
                   FROM shifts s JOIN shift_segments ss ON ss.shift_id = s.id
                   WHERE s.user_id = (SELECT user_id FROM shifts WHERE id = ?1)
                   GROUP BY ss.shift_id HAVING COUNT(*) = COUNT(ss.end_at)) worked ON worked.shift_id = other.id
             LEFT JOIN manual_breaks later ON later.user_id = old.user_id AND later.start_at = ${BREAK_AFTER("old.user_id", "worked")}
               -- The break the old one is on too may start a few seconds after its end (#227).
               AND later.start_at > covered.end_at AND later.start_at IS NOT ${BREAK_AFTER("old.user_id", "covered")}
             WHERE old.id = ?1 AND old.credited_submission_id IS NOT NULL
               -- Another part keeps the form here, unless it's one from before a segment never clocked out of.
               AND NOT EXISTS (SELECT 1 FROM shift_segments part WHERE part.shift_id = ?1 AND part.time_activity_id IS NOT ?2
                 AND NOT (gone.end_at IS NULL AND part.end_at IS NOT NULL AND part.end_at <= gone.start_at AND worked.end_at > gone.start_at))
               AND (?2 IS NOT NULL OR worked.start_at - gone.start_at <= ${REPLACEMENT_START_SECONDS})
               AND (${replacesOpen} OR (?2 IS NOT NULL AND ${MOSTLY_WITHIN("worked.start_at", workedEnd, "covered")}))
             ORDER BY IIF(${replacesOpen}, MAX(worked.start_at - gone.start_at, 0), NULL) NULLS LAST,
               ${OVERLAP("worked.start_at", "worked.end_at", "covered")} DESC LIMIT 1
           ) AS f
           WHERE shifts.id = f.id`,
        )
        .bind(shiftId, d?.timeActivityId ?? null, d?.eventAt ?? null),
      this.db
        .prepare(`UPDATE shifts SET credited_submission_id = NULL WHERE id = ?1 AND EXISTS (SELECT 1 FROM shifts WHERE ${moving})`)
        .bind(shiftId),
      this.db
        .prepare(
          `UPDATE reminder_tasks SET due_at = ?2
           WHERE state IN (${TASK_ACTIVE}) AND shift_id IN (SELECT id FROM shifts WHERE ${moving})`,
        )
        .bind(shiftId, now),
      this.db
        .prepare(`UPDATE shifts SET credited_submission_id = substr(credited_submission_id, ${MOVING.length + 1}) WHERE ${moving}`)
        .bind(shiftId),
    ];
  }

  /**
   * A Shift of the user's changed: if it replaces a segment never clocked out
   * of whose delete came first, that segment's form counts for it (#207).
   *
   * After the Shift is saved, not while it's looked up: a delete handled at the
   * same moment either landed before this, or finds the Shift itself. And after
   * it's joined across breaks, so Shifts are compared whole.
   */
  async #creditReplacements(userId: number, now: number): Promise<void> {
    const waiting = await this.db
      .prepare("SELECT id FROM shifts WHERE user_id = ? AND unfinished_start_at IS NOT NULL AND credited_submission_id IS NOT NULL")
      .bind(userId)
      .all<{ id: string }>();
    for (const { id } of waiting.results) await this.db.batch(this.#moveCredit(id, null, now));
  }

  /**
   * A Shift no check was made for takes its times from its segments and breaks
   * (ADR-0001): it starts at its first clock-in, and it ends
   *  - never while a segment is open, or while a break it ran into is open;
   *  - at the end of a break its last segment ran into, when nothing resumed;
   *  - otherwise at its last segment's end.
   * Once it has an end, its Grace Period is timed from that end; a Shift
   * already in its Grace Period keeps the length it was given. One that loses
   * its end (a break started) is open again: with a Scheduled Shift, its
   * planned end is due to be checked (#24); without one, nothing is due.
   * A Shift treated as ended at its planned end stays so while it's open; a
   * real end takes over.
   *
   * A break's Shifts are given by where the break starts, and found by the
   * statements themselves: a clock-out saved, or a Shift folded away, since an
   * earlier lookup would be missed (#190).
   */
  #refreshTimes(shift: string | { userId: number; endingNear: number }, graceSeconds: number, now: number): D1PreparedStatement[] {
    // The Shifts' ids, from the values as the parameters numbered from `n`.
    const idsFrom = (n: number) => (typeof shift === "string" ? `(?${n})` : SHIFTS_ENDING_NEAR(`?${n}`, `?${n + 1}`));
    const idValues = typeof shift === "string" ? [shift] : [shift.userId, shift.endingNear];
    const grace = `CASE WHEN shifts.status = 'grace' THEN shifts.grace_ends_at - shifts.end_at ELSE ?1 END`;
    // One already too late stays so with no end, or once 24 hours have passed since it was first known (ADR-0001).
    const tooLate = `(shifts.created_at - shifts.start_at > ?3 OR COALESCE(shifts.created_at - r.end_at > ?2, 0)
      OR (shifts.status = 'too_late' AND (r.end_at IS NULL OR ?4 - shifts.created_at > ?2)))`;
    return [
      this.db
        .prepare(
          `UPDATE shifts SET start_at = s.start_at
           FROM (SELECT shift_id, MIN(start_at) AS start_at FROM shift_segments WHERE shift_id IN ${idsFrom(1)} GROUP BY shift_id) AS s
           WHERE shifts.id = s.shift_id AND shifts.status IN (${RETIMED})`,
        )
        .bind(...idValues),
      this.db
        .prepare(
          `UPDATE shifts SET
             end_at = r.end_at,
             grace_ends_at = r.end_at + ${grace},
             due_at = CASE
               WHEN ${tooLate} THEN NULL
               WHEN r.end_at IS NULL THEN ${SCHEDULE_CHECK_DUE}
               -- The same end: a failing Reminder keeps waiting for its next try (#201).
               WHEN shifts.status = 'grace' AND r.end_at = shifts.end_at THEN shifts.due_at
               ELSE r.end_at + ${grace} END,
             status = CASE WHEN ${tooLate} THEN 'too_late' WHEN r.end_at IS NULL THEN 'open' ELSE 'grace' END,
             ended_by_schedule = 0
           FROM (
             SELECT seg.shift_id,
                    CASE
                      WHEN seg.still_open THEN NULL
                      WHEN b.time_activity_id IS NOT NULL THEN b.end_at
                      ELSE seg.end_at END AS end_at
             FROM (SELECT shift_id, MAX(start_at) AS start_at, MAX(end_at) AS end_at, MAX(end_at IS NULL) AS still_open
                   FROM shift_segments WHERE shift_id IN ${idsFrom(5)} GROUP BY shift_id) AS seg
             JOIN shifts owner ON owner.id = seg.shift_id
             -- Of two with the same start, a finished one: the other would keep the Shift open.
             LEFT JOIN manual_breaks b ON b.time_activity_id = (
               SELECT time_activity_id FROM manual_breaks WHERE user_id = owner.user_id AND start_at = ${BREAK_AFTER("owner.user_id", "seg")}
               ORDER BY end_at DESC LIMIT 1)
           ) AS r
           WHERE shifts.id = r.shift_id AND shifts.status IN (${RETIMED})
             -- Treated as ended at its planned end (#24): still open, it stays so ended.
             AND NOT (r.end_at IS NULL AND shifts.ended_by_schedule = 1)`,
        )
        .bind(graceSeconds, BACKFILL_CUTOFF_SECONDS, RETENTION_SECONDS, now, ...idValues),
    ];
  }

  /**
   * A Shift Segment was deleted (`admin_delete`, or an approved delete
   * request). A Shift not yet checked takes its times from the segments left
   * (a geofence approval's recreated record may be the only one closed). Once
   * a Shift has no segments left, its pending steps are cancelled: the cron
   * skips it while `deleted_at` is set. A segment that was never recorded
   * changes no Shift, but its delete is remembered (#151). A delete older than
   * the segment's last delivery changes no Shift either (#155): the statement that
   * removes it checks this itself, so an edit landing meanwhile is kept.
   *
   * A finished segment's times are kept, to recognise it if it's restored as
   * another record (#164). If that record is in the Shift already, having
   * arrived first, the segment's place is taken. If it became a Shift of its
   * own, it's folded in first ({@link #foldReplacement}, #167), or if it was
   * checked by then, takes the Shift's form ({@link #moveCredit}, #187).
   *
   * Of a segment never clocked out of, only the clock-in is kept, and only when
   * the Shift still has a form for a replacement to take (#207).
   *
   * If its Shift is folded into another between the lookup and the delete,
   * nothing is deleted and both run again (#190).
   */
  async deleteSegment(d: RecordDelete, opts: { gracePeriodMinutes: number; now: number }): Promise<void> {
    await this.#rememberDelete(d);
    for (let i = 0; !(await this.#tryDeleteSegment(d, opts.gracePeriodMinutes * 60, opts.now)); i++) {
      // Failing the delivery makes Connecteam send it again.
      if (i === MAX_LOOKUPS) throw new Error("a deleted Shift Segment's Shift kept changing while it was deleted");
    }
  }

  /** Look up a deleted segment's Shift and delete the segment from it. `false`, with nothing deleted, when that stopped being its Shift in between. */
  async #tryDeleteSegment(d: RecordDelete, graceSeconds: number, now: number): Promise<boolean> {
    await this.#foldReplacement(d, graceSeconds, now);
    const known = await this.db
      .prepare("SELECT shift_id FROM shift_segments WHERE time_activity_id = ?")
      .bind(d.timeActivityId)
      .first<{ shift_id: string }>();
    if (!known) return true;
    const results = await this.db.batch([
      ...this.#moveCredit(known.shift_id, d, now),
      this.db
        .prepare(
          `INSERT OR REPLACE INTO deleted_segments (time_activity_id, shift_id, start_at, end_at, taken_by)
           SELECT time_activity_id, shift_id, start_at, end_at,
             (SELECT o.time_activity_id FROM shift_segments o
              WHERE o.shift_id = shift_segments.shift_id AND o.time_activity_id != ?1
                AND ${SEGMENT_MOSTLY_WITHIN("o", "shift_segments")} LIMIT 1)
           FROM shift_segments
           WHERE time_activity_id = ?1 AND shift_id = ?3 AND end_at IS NOT NULL AND ${NOT_EDITED_SINCE("?2")}`,
        )
        .bind(d.timeActivityId, d.eventAt, known.shift_id),
      // Forgotten once a finished record that took its place is deleted too (ADR-0001).
      this.db
        .prepare(
          `UPDATE shifts SET unfinished_start_at = CASE
             WHEN gone.end_at IS NULL THEN gone.start_at
             WHEN gone.end_at <= shifts.unfinished_start_at THEN shifts.unfinished_start_at END
           FROM (SELECT start_at, end_at FROM shift_segments WHERE time_activity_id = ?1 AND shift_id = ?3 AND ${NOT_EDITED_SINCE("?2")}) AS gone
           WHERE shifts.id = ?3 AND shifts.credited_submission_id IS NOT NULL`,
        )
        .bind(d.timeActivityId, d.eventAt, known.shift_id),
      this.db
        .prepare(`DELETE FROM shift_segments WHERE time_activity_id = ?1 AND shift_id = ?3 AND ${NOT_EDITED_SINCE("?2")}`)
        .bind(d.timeActivityId, d.eventAt, known.shift_id),
      ...this.#refreshTimes(known.shift_id, graceSeconds, now),
      this.db
        .prepare(
          `UPDATE shifts SET deleted_at = ?
           WHERE id = ? AND NOT EXISTS (SELECT 1 FROM shift_segments WHERE shift_id = shifts.id)`,
        )
        .bind(now, known.shift_id),
      // A deleted Shift's Reminder Task is deleted at once (or never created).
      this.db
        .prepare(
          `UPDATE reminder_tasks SET due_at = ?1
           WHERE shift_id = ?2 AND state IN (${TASK_ACTIVE})
             AND EXISTS (SELECT 1 FROM shifts WHERE id = ?2 AND deleted_at IS NOT NULL)`,
        )
        .bind(now, known.shift_id),
      this.db
        .prepare("SELECT NOT EXISTS (SELECT 1 FROM shift_segments WHERE time_activity_id = ? AND shift_id != ?) AS settled")
        .bind(d.timeActivityId, known.shift_id),
    ]);
    return (results.at(-1)!.results[0] as { settled: number }).settled === 1;
  }

  /**
   * Lease up to `limit` Shifts whose next step is due, oldest due first. A
   * Shift another run holds is skipped, so overlapping runs never work the
   * same Shift, and so is a deleted one, and one held for Quiet Hours (its
   * Escalation goes out in the Escalation Summary, {@link takeHeld}).
   */
  async takeDue(now: number, limit: number): Promise<ShiftRow[]> {
    const due = await this.db
      .prepare(
        `SELECT * FROM shifts WHERE due_at <= ? AND deleted_at IS NULL AND (lease_until IS NULL OR lease_until <= ?) AND held = 0
         ORDER BY due_at LIMIT ?`,
      )
      .bind(now, now, limit)
      .all<Record<string, unknown>>();

    const taken: ShiftRow[] = [];
    for (const r of due.results) {
      const lease = await this.db
        .prepare("UPDATE shifts SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)")
        .bind(now + LEASE_SECONDS, r.id, now)
        .run();
      if (lease.meta.changes === 1) taken.push(toShift(r));
    }
    return taken;
  }

  /**
   * Lease up to `limit` Shifts whose Escalation was held for Quiet Hours, for
   * the Escalation Summary (#29), oldest first. Quiet Hours are over when
   * this is called, so each is taken whatever its due time, unless it's
   * waiting out a backoff after a failed send.
   */
  async takeHeld(now: number, limit: number): Promise<ShiftRow[]> {
    const due = await this.db
      .prepare(
        `SELECT * FROM shifts WHERE held = 1 AND status = 'reminded' AND deleted_at IS NULL
           AND (due_at <= ?1 OR attempts = 0) AND (lease_until IS NULL OR lease_until <= ?1)
         ORDER BY due_at LIMIT ?2`,
      )
      .bind(now, limit)
      .all<Record<string, unknown>>();
    const taken: ShiftRow[] = [];
    for (const r of due.results) {
      const lease = await this.db
        .prepare("UPDATE shifts SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)")
        .bind(now + LEASE_SECONDS, r.id, now)
        .run();
      if (lease.meta.changes === 1) taken.push(toShift(r));
    }
    return taken;
  }

  /**
   * The open Shift's Scheduled Shift plans to end at `plannedEnd`, still
   * ahead: check again then, as an Admin may move it (#24).
   */
  async checkScheduleAt(shiftId: string, plannedEnd: number): Promise<void> {
    await this.db
      .prepare("UPDATE shifts SET due_at = ?1, scheduled_end_at = ?1, lease_until = NULL WHERE id = ?2 AND status = 'open'")
      .bind(plannedEnd, shiftId)
      .run();
  }

  /** The open Shift's Scheduled Shift isn't found (#24): it waits for the real clock-out. */
  async noScheduledShift(shiftId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE shifts SET scheduler_shift_id = NULL, scheduled_end_at = NULL, due_at = NULL, lease_until = NULL WHERE id = ? AND status = 'open'",
      )
      .bind(shiftId)
      .run();
  }

  /**
   * Still open at its Scheduled Shift's planned end (#24): treat it as ending
   * then. Its Grace Period runs from the planned end, and the 24-hour rule
   * applies to it as to a recorded end.
   */
  async endBySchedule(shiftId: string, plannedEnd: number, graceSeconds: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE shifts SET
           end_at = ?1, scheduled_end_at = ?1, ended_by_schedule = 1, grace_ends_at = ?1 + ?2, lease_until = NULL,
           due_at = CASE WHEN created_at - ?1 > ?4 THEN NULL ELSE ?1 + ?2 END,
           status = CASE WHEN created_at - ?1 > ?4 THEN 'too_late' ELSE 'grace' END
         WHERE id = ?3 AND status = 'open'`,
      )
      .bind(plannedEnd, graceSeconds, shiftId, BACKFILL_CUTOFF_SECONDS)
      .run();
  }

  /**
   * Whether the Shift is clocked in, on a break it never ended, or ended, by
   * its segments and manual breaks now (#24): which Reminder it gets.
   */
  async openState(shiftId: string): Promise<"clocked_in" | "on_break" | "ended"> {
    const r = await this.db
      .prepare(
        `SELECT
           EXISTS (SELECT 1 FROM shift_segments WHERE shift_id = ?1 AND end_at IS NULL) AS clocked_in,
           (SELECT COUNT(*) > 0 AND MAX(b.end_at) IS NULL FROM (SELECT MAX(start_at) AS start_at, MAX(end_at) AS end_at FROM shift_segments WHERE shift_id = ?1) last
             JOIN shifts s ON s.id = ?1
             JOIN manual_breaks b ON b.user_id = s.user_id AND b.start_at = ${BREAK_AFTER("s.user_id", "last")}
           ) AS on_break`,
      )
      .bind(shiftId)
      .first<{ clocked_in: number; on_break: number }>();
    return r?.clocked_in ? "clocked_in" : r?.on_break ? "on_break" : "ended";
  }

  /** Hold the Shift's Escalation for Quiet Hours, until `releaseAt` (#29). */
  async hold(shiftId: string, releaseAt: number): Promise<void> {
    await this.db
      .prepare("UPDATE shifts SET held = 1, due_at = ?, lease_until = NULL WHERE id = ? AND status = 'reminded'")
      .bind(releaseAt, shiftId)
      .run();
  }

  /** Let the next run try this Shift again. */
  async release(shiftId: string): Promise<void> {
    await this.db.prepare("UPDATE shifts SET lease_until = NULL WHERE id = ?").bind(shiftId).run();
  }

  /**
   * The user's Shifts that still need a form, for crediting (#26): open, in
   * their Grace Period, or a Missed Form (reminded or escalated), not deleted
   * and not yet credited.
   */
  async creditCandidates(userId: number): Promise<CreditCandidate[]> {
    const rows = await this.db
      .prepare(
        `SELECT id, start_at, start_tz, grace_ends_at, restored_at, status, form_ids FROM shifts
         WHERE user_id = ? AND status IN (${NEEDS_FORM}) AND deleted_at IS NULL AND credited_submission_id IS NULL`,
      )
      .bind(userId)
      .all<Record<string, unknown>>();
    return rows.results.map((r) => ({
      id: String(r.id),
      startAt: Number(r.start_at),
      startTz: String(r.start_tz),
      graceEndsAt: r.grace_ends_at === null ? null : Number(r.grace_ends_at),
      restoredAt: r.restored_at === null ? null : Number(r.restored_at),
      status: r.status as CreditCandidate["status"],
      formIds: JSON.parse(String(r.form_ids)) as number[],
    }));
  }

  /** The Shift this submission is already credited to, or `null`. */
  async creditedTo(formSubmissionId: string): Promise<string | null> {
    const r = await this.db
      .prepare("SELECT id FROM shifts WHERE credited_submission_id = ?")
      .bind(formSubmissionId)
      .first<{ id: string }>();
    return r?.id ?? null;
  }

  /**
   * Credit a submission to a Shift: it's submitted, and nothing more is due
   * (no Reminder, no Escalation). Returns `false`, changing nothing, when the
   * Shift no longer needs a form or the submission already counts for another.
   * Its Reminder Task, if any, is due `now` to be closed.
   */
  async credit(shiftId: string, submission: Pick<FormSubmission, "formSubmissionId" | "submissionTimestamp">, now: number): Promise<boolean> {
    const { formSubmissionId, submissionTimestamp } = submission;
    const [r] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE shifts SET ${SUBMITTED}, credited_submission_id = ?1, credited_at = ?3, credited_sent_at = ?4
           WHERE id = ?2 AND status IN (${NEEDS_FORM}) AND deleted_at IS NULL AND credited_submission_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM shifts WHERE credited_submission_id = ?1)`,
        )
        .bind(formSubmissionId, shiftId, now, submissionTimestamp),
      this.db
        .prepare(
          `UPDATE reminder_tasks SET due_at = ?1
           WHERE shift_id = ?2 AND state IN (${TASK_ACTIVE})
             AND EXISTS (SELECT 1 FROM shifts WHERE id = ?2 AND credited_submission_id = ?3)`,
        )
        .bind(now, shiftId, formSubmissionId),
    ]);
    return r!.meta.changes === 1;
  }

  /**
   * Claim a send before it goes out. Returns `true` when this caller holds the
   * claim; `false` when it is already claimed or done, or the Shift was folded
   * into another meanwhile (#166), so the send must not go.
   */
  async claimSend(claimKey: string, shiftId: string, now: number): Promise<boolean> {
    const r = await this.db
      .prepare(
        `INSERT OR IGNORE INTO send_claims (claim_key, shift_id, state, claimed_at)
         SELECT ?1, ?2, 'claimed', ?3 WHERE EXISTS (SELECT 1 FROM shifts WHERE id = ?2)`,
      )
      .bind(claimKey, shiftId, now)
      .run();
    return r.meta.changes === 1;
  }

  /**
   * The claim's state at `now`, or `null` when nothing holds it. A claim held
   * for more than {@link STUCK_CLAIM_SECONDS} is `stuck`: the run that took it
   * died mid-send or the send got no answer, so whether it went out is
   * unknown, and it's never retried.
   */
  async sendState(claimKey: string, now: number): Promise<SendState> {
    const r = await this.db
      .prepare("SELECT state, claimed_at FROM send_claims WHERE claim_key = ?")
      .bind(claimKey)
      .first<{ state: "claimed" | "done"; claimed_at: number }>();
    if (!r) return null;
    return r.state === "claimed" && r.claimed_at <= now - STUCK_CLAIM_SECONDS ? "stuck" : r.state;
  }

  /**
   * Whether anyone has been sent this Shift's Escalation: `unconfirmed` when
   * the only sends got no answer, so it may have gone out; `null` for no one.
   */
  async escalationSent(shiftId: string): Promise<"sent" | "unconfirmed" | null> {
    const r = await this.db
      .prepare("SELECT MAX(state = 'done') AS sent FROM send_claims WHERE shift_id = ? AND claim_key LIKE 'escalation:%'")
      .bind(shiftId)
      .first<{ sent: number | null }>();
    return r?.sent == null ? null : r.sent === 1 ? "sent" : "unconfirmed";
  }

  /** A send failed: drop its claim so a later run can try again. */
  async releaseSend(claimKey: string): Promise<void> {
    await this.db.prepare("DELETE FROM send_claims WHERE claim_key = ? AND state = 'claimed'").bind(claimKey).run();
  }

  /**
   * The Reminder went out (`outcome === "ok"`): mark its claim done, and make
   * the escalation point due `escalateAt`. With the Reminder Task on, its
   * creation is due at once, on the board set now.
   */
  async markReminded(
    shiftId: string,
    claimKey: string,
    now: number,
    escalateAt: number,
    reminderTask: { boardId: string } | null,
  ): Promise<void> {
    await this.db.batch([this.#sendDone(claimKey, now), ...this.#reminded(shiftId, now, now, escalateAt, reminderTask)]);
  }

  /**
   * The Reminder was given up on (#33): it kept failing, or its claim was
   * stuck. The Shift's other steps carry on as if it had gone out: the
   * escalation point is due `escalateAt`, and the Reminder Task, if on, is due
   * at once. `reminded_at` stays `null`, so the Escalation says so.
   */
  async giveUpReminder(
    shiftId: string,
    u: Undelivered,
    escalateAt: number,
    reminderTask: { boardId: string } | null,
  ): Promise<void> {
    await this.db.batch([this.#undelivered(u), ...this.#reminded(shiftId, null, u.givenUpAt, escalateAt, reminderTask)]);
  }

  #reminded(
    shiftId: string,
    remindedAt: number | null,
    now: number,
    escalateAt: number,
    reminderTask: { boardId: string } | null,
  ): D1PreparedStatement[] {
    return [
      this.db
        // A submission credited mid-send wins: the Shift stays submitted.
        .prepare(
          `UPDATE shifts SET status = 'reminded', reminded_at = ?, due_at = ?, lease_until = NULL, attempts = 0, failing_since = NULL
           WHERE id = ? AND status = 'grace'`,
        )
        .bind(remindedAt, escalateAt, shiftId),
      ...(reminderTask
        ? [
            this.db
              .prepare(
                `INSERT OR IGNORE INTO reminder_tasks (shift_id, board_id, state, due_at, created_at)
                 SELECT id, ?, 'pending', ?, ? FROM shifts WHERE id = ? AND status = 'reminded'`,
              )
              .bind(reminderTask.boardId, now, now, shiftId),
          ]
        : []),
    ];
  }

  /** One recipient's send went out (`outcome === "ok"`). */
  async markSendDone(claimKey: string, now: number): Promise<void> {
    await this.#sendDone(claimKey, now).run();
  }

  /**
   * Every Escalation went out, or the ones still owed were given up on (#33),
   * or there was nobody to send it to (#152), recorded with it: nothing more is due for this Shift itself. Its open
   * Reminder Task is re-checked hourly from now on.
   */
  async markEscalated(shiftId: string, now: number, undelivered: Undelivered | null = null): Promise<void> {
    await this.db.batch([
      ...(undelivered ? [this.#undelivered(undelivered)] : []),
      this.db
        .prepare(
          `UPDATE shifts SET status = 'escalated', due_at = NULL, lease_until = NULL, attempts = 0, failing_since = NULL, held = 0
           WHERE id = ? AND status = 'reminded'`,
        )
        .bind(shiftId),
      this.db
        .prepare(
          `UPDATE reminder_tasks SET due_at = MIN(COALESCE(due_at, ?1), ?1)
           WHERE shift_id = ?2 AND state IN (${TASK_ACTIVE})
             AND EXISTS (SELECT 1 FROM shifts WHERE id = ?2 AND status = 'escalated')`,
        )
        .bind(now + TASK_RECHECK_SECONDS, shiftId),
    ]);
  }

  /**
   * Lease up to `limit` Reminder Tasks whose next step is due, oldest due
   * first, as {@link takeDue} does for Shifts, leaving out creates, ticks or
   * hourly re-checks held by a block (#34, #150). A task to close or
   * delete is always taken. Keep in step with `heldStep`
   * (./cron/reminderTask.ts).
   */
  async takeDueTasks(now: number, limit: number, take = { creates: true, ticks: true, rechecks: true }): Promise<ReminderTaskRow[]> {
    const due = await this.db
      .prepare(
        `${TASK_SELECT}
         WHERE t.due_at <= ?1 AND (t.lease_until IS NULL OR t.lease_until <= ?1)
           AND (?3 OR t.task_id IS NOT NULL)
           AND (?4 OR t.tick IS NOT 'ticked' OR ${TASK_CLOSING})
           AND (?5 OR t.task_id IS NULL OR t.tick IS 'ticked' OR s.status <> 'escalated' OR ${TASK_CLOSING})
         ORDER BY t.due_at LIMIT ?2`,
      )
      .bind(now, limit, take.creates ? 1 : 0, take.ticks ? 1 : 0, take.rechecks ? 1 : 0)
      .all<Record<string, unknown>>();

    const taken: ReminderTaskRow[] = [];
    for (const r of due.results) {
      const lease = await this.db
        .prepare("UPDATE reminder_tasks SET lease_until = ? WHERE shift_id = ? AND (lease_until IS NULL OR lease_until <= ?)")
        .bind(now + LEASE_SECONDS, r.id, now)
        .run();
      if (lease.meta.changes === 1) taken.push(toTask(r));
    }
    return taken;
  }

  /**
   * The Reminder Task was created (`outcome === "ok"`): store its id, title,
   * users and description with its claim marked done, in one batch, so no
   * later run can create a second.
   */
  async markTaskCreated(
    shiftId: string,
    claimKey: string,
    task: { id: string; title: string; userIds: number[]; description: string },
    now: number,
  ): Promise<void> {
    await this.db.batch([
      this.#sendDone(claimKey, now),
      this.db
        .prepare(
          `UPDATE reminder_tasks SET
             task_id = ?3, title = ?4, user_ids = ?5, description = ?6, state = 'open', lease_until = NULL,
             attempts = 0, failing_since = NULL,
             due_at = ${TASK_NEXT_DUE}
           WHERE shift_id = ?2`,
        )
        .bind(now, shiftId, task.id, task.title, JSON.stringify(task.userIds), task.description),
    ]);
  }

  /**
   * A `task_completed` delivery (#28). An open Reminder Task ticked for the
   * first time with no credited submission is due at once, to be reopened
   * with the tick DM. A later tick, a tick after our own close (which sends
   * no webhook anyway) or any other Quick Task changes nothing.
   */
  async recordTick(d: { taskIds: string[] }, now: number): Promise<number> {
    const results = await this.db.batch([
      ...d.taskIds.map((taskId) =>
        this.db
          .prepare(
            `UPDATE reminder_tasks SET tick = 'ticked', due_at = ?1
             WHERE task_id = ?2 AND state = 'open' AND tick IS NULL
               AND EXISTS (SELECT 1 FROM shifts s WHERE s.id = reminder_tasks.shift_id
                           AND s.deleted_at IS NULL AND s.credited_submission_id IS NULL)`,
          )
          .bind(now, taskId),
      ),
    ]);
    return results.slice(1).reduce((n, r) => n + r.meta.changes, 0);
  }

  /**
   * The ticked Reminder Task was reopened and the tick DM went out (`outcome
   * === "ok"`), or the tick DM was given up on (#33, recorded with it).
   */
  async markTickHandled(shiftId: string, claim: { done: string } | { undelivered: Undelivered }, now: number): Promise<void> {
    await this.db.batch([
      "done" in claim ? this.#sendDone(claim.done, now) : this.#undelivered(claim.undelivered),
      this.db.prepare("UPDATE reminder_tasks SET tick = 'reopened' WHERE shift_id = ? AND tick = 'ticked'").bind(shiftId),
      // A second statement: a `SET` reads the row as it was, so the next step must see the new tick.
      this.db
        .prepare(
          `UPDATE reminder_tasks SET lease_until = NULL, attempts = 0, failing_since = NULL, due_at = ${TASK_NEXT_DUE}
           WHERE shift_id = ?2`,
        )
        .bind(now, shiftId),
    ]);
  }

  /** Whether the employee ever ticked this Shift's Reminder Task without submitting, for the Escalation. */
  async taskTicked(shiftId: string): Promise<boolean> {
    const r = await this.db
      .prepare("SELECT 1 AS ticked FROM reminder_tasks WHERE shift_id = ? AND tick IS NOT NULL")
      .bind(shiftId)
      .first<{ ticked: number }>();
    return r !== null;
  }

  /** The Reminder Task has nothing more to do: done, or its creation given up on (#33, recorded with it). */
  async finishTask(shiftId: string, state: "completed" | "deleted" | "skipped", undelivered: Undelivered | null = null): Promise<void> {
    await this.db.batch([
      ...(undelivered ? [this.#undelivered(undelivered)] : []),
      this.db
        .prepare(
          "UPDATE reminder_tasks SET state = ?, due_at = NULL, lease_until = NULL, attempts = 0, failing_since = NULL WHERE shift_id = ?",
        )
        .bind(state, shiftId),
    ]);
  }

  /** Nothing to do for the open Reminder Task yet: schedule its next step. */
  async rescheduleTask(shiftId: string, now: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE reminder_tasks SET lease_until = NULL, attempts = 0, failing_since = NULL, due_at = ${TASK_NEXT_DUE}
         WHERE shift_id = ?2`,
      )
      .bind(now, shiftId)
      .run();
  }

  /**
   * The Shift's due step failed (#33): try it again `waitSeconds` from now,
   * counting the failure. Only while the Shift is still at that step: a
   * credit or delete that landed mid-step keeps what it set.
   */
  async backOff(shiftId: string, status: ShiftStatus, now: number, waitSeconds: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE shifts SET lease_until = NULL,
           due_at = CASE WHEN status = ?2 AND due_at IS NOT NULL THEN ?3 ELSE due_at END,
           attempts = CASE WHEN status = ?2 THEN attempts + 1 ELSE attempts END,
           failing_since = CASE WHEN status = ?2 THEN COALESCE(failing_since, ?4) ELSE failing_since END
         WHERE id = ?1`,
      )
      .bind(shiftId, status, now + waitSeconds, now)
      .run();
  }

  /**
   * The Reminder Task's due step failed (#33): try it again `waitSeconds`
   * from now, counting the failure, unless a credit, delete or tick that
   * landed mid-step made a step due sooner.
   */
  async backOffTask(shiftId: string, now: number, waitSeconds: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE reminder_tasks SET lease_until = NULL, attempts = attempts + 1, failing_since = COALESCE(failing_since, ?2),
           due_at = CASE WHEN due_at > ?2 THEN due_at ELSE ?3 END
         WHERE shift_id = ?1 AND due_at IS NOT NULL`,
      )
      .bind(shiftId, now, now + waitSeconds)
      .run();
  }

  /** The sends given up on that the condition's all clear hasn't listed yet, oldest first (#33). */
  async openUndelivered(alert: AlertCondition): Promise<Undelivered[]> {
    const rows = await this.db
      // Given up together (a block lifting), each Shift's sends read in the order they'd have gone.
      .prepare(
        `SELECT * FROM undelivered WHERE alert = ? AND cleared_at IS NULL
         ORDER BY given_up_at, shift_start, CASE kind WHEN 'reminder' THEN 0 WHEN 'task' THEN 1 WHEN 'tick' THEN 2 ELSE 3 END, send_key`,
      )
      .bind(alert)
      .all<Record<string, unknown>>();
    return rows.results.map((r) => ({
      sendKey: String(r.send_key),
      kind: r.kind as SendKind,
      userId: Number(r.user_id),
      name: String(r.name),
      shiftStart: Number(r.shift_start),
      shiftTz: String(r.shift_tz),
      outcome: r.outcome as Undelivered["outcome"],
      alert: r.alert as AlertCondition,
      status: r.status === null ? null : Number(r.status),
      failingSince: Number(r.failing_since),
      givenUpAt: Number(r.given_up_at),
    }));
  }

  /**
   * Whether sends are failing now (#33): a send was given up on, and none has
   * gone out since. A give-up and a send in the same run count as failing.
   * One an all clear has listed is over, even once the send that ended it has
   * been removed (#145).
   */
  async sendsFailing(): Promise<boolean> {
    const r = await this.db
      .prepare(
        `SELECT (SELECT MAX(given_up_at) FROM undelivered WHERE alert = 'messages' AND cleared_at IS NULL) AS gave_up,
                (SELECT MAX(done_at) FROM send_claims WHERE done_at IS NOT NULL) AS sent`,
      )
      .first<{ gave_up: number | null; sent: number | null }>();
    return r?.gave_up != null && (r.sent == null || r.gave_up >= r.sent);
  }

  /**
   * A Failure Alert's claims (#33) that are stuck count as posted, so nothing
   * is posted twice: an alert is raised as of its claim, an all clear cleared.
   */
  async settleStuckAlerts(now: number): Promise<number> {
    const [a, b] = await this.db.batch([
      this.db
        .prepare("UPDATE failure_alerts SET state = 'raised', alerted_at = claimed_at WHERE state = 'alerting' AND claimed_at <= ?")
        .bind(now - STUCK_CLAIM_SECONDS),
      this.db
        .prepare("UPDATE failure_alerts SET state = 'clear' WHERE state = 'clearing' AND claimed_at <= ?")
        .bind(now - STUCK_CLAIM_SECONDS),
    ]);
    return a!.meta.changes + b!.meta.changes;
  }

  /**
   * Claim the condition's alert, before posting it. Returns `false`, posting
   * nothing, while it's held back: within `holdSeconds` of its last alert, or
   * another run's claim.
   */
  async claimAlert(condition: AlertCondition, now: number, holdSeconds: number): Promise<boolean> {
    const [, claim] = await this.db.batch([
      this.db.prepare("INSERT OR IGNORE INTO failure_alerts (condition, state) VALUES (?, 'clear')").bind(condition),
      this.db
        .prepare(
          `UPDATE failure_alerts SET state = 'alerting', claimed_at = ?2, quiet = CASE WHEN state = 'clear' THEN 1 ELSE quiet END
           WHERE condition = ?1 AND state IN ('clear', 'raised') AND (alerted_at IS NULL OR alerted_at <= ?3)`,
        )
        .bind(condition, now, now - holdSeconds),
    ]);
    return claim!.meta.changes === 1;
  }

  /** The alert went out (`outcome === "ok"`): the condition is raised, and owes an all clear. */
  async alertPosted(condition: AlertCondition, now: number): Promise<void> {
    await this.db
      .prepare("UPDATE failure_alerts SET state = 'raised', alerted_at = ?, quiet = 0 WHERE condition = ? AND state = 'alerting'")
      .bind(now, condition)
      .run();
  }

  /**
   * The condition is raised without an alert: its post failed (the next run
   * tries again), or it's held back with sends to list, so the all clear
   * still lists them.
   */
  async raiseQuietly(condition: AlertCondition): Promise<void> {
    await this.db.batch([
      this.db.prepare("INSERT OR IGNORE INTO failure_alerts (condition, state) VALUES (?, 'clear')").bind(condition),
      this.db
        .prepare(
          `UPDATE failure_alerts SET state = 'raised', quiet = CASE WHEN state = 'clear' THEN 1 ELSE quiet END
           WHERE condition = ? AND state IN ('clear', 'alerting')`,
        )
        .bind(condition),
    ]);
  }

  /**
   * Claim the condition's all clear, before posting it. `null` unless it's
   * raised; `quiet` when its alert never reached the client (#34).
   */
  async claimAllClear(condition: AlertCondition, now: number): Promise<{ quiet: boolean } | null> {
    const r = await this.db
      .prepare(
        "UPDATE failure_alerts SET state = 'clearing', claimed_at = ? WHERE condition = ? AND state = 'raised' RETURNING quiet",
      )
      .bind(now, condition)
      .first<{ quiet: number }>();
    return r ? { quiet: r.quiet === 1 } : null;
  }

  /** The all clear went out (`outcome === "ok"`), listing these sends: they're cleared. */
  async allClearPosted(condition: AlertCondition, sendKeys: string[], now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE failure_alerts SET state = 'clear' WHERE condition = ? AND state = 'clearing'").bind(condition),
      ...sendKeys.map((k) => this.db.prepare("UPDATE undelivered SET cleared_at = ? WHERE send_key = ?").bind(now, k)),
    ]);
  }

  /** The all clear's post failed: still raised, so the next run tries again. */
  async releaseAllClear(condition: AlertCondition): Promise<void> {
    await this.db.prepare("UPDATE failure_alerts SET state = 'raised' WHERE condition = ? AND state = 'clearing'").bind(condition).run();
  }

  /** Let the next run try this Reminder Task again. */
  async releaseTask(shiftId: string): Promise<void> {
    await this.db.prepare("UPDATE reminder_tasks SET lease_until = NULL WHERE shift_id = ?").bind(shiftId).run();
  }

  /**
   * The saved times of the Shift Segments and manual breaks we know, by id,
   * for the sweep to compare with what Connecteam has now (#32).
   */
  async knownRecords(ids: string[]): Promise<Map<string, { startAt: number; endAt: number | null }>> {
    const known = new Map<string, { startAt: number; endAt: number | null }>();
    // D1 binds at most 100 parameters per statement.
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const marks = chunk.map(() => "?").join(", ");
      const rows = await this.db
        .prepare(
          `SELECT time_activity_id, start_at, end_at FROM shift_segments WHERE time_activity_id IN (${marks})
           UNION ALL
           SELECT time_activity_id, start_at, end_at FROM manual_breaks WHERE time_activity_id IN (${marks})`,
        )
        .bind(...chunk, ...chunk)
        .all<{ time_activity_id: string; start_at: number; end_at: number | null }>();
      for (const r of rows.results) known.set(r.time_activity_id, { startAt: r.start_at, endAt: r.end_at });
    }
    return known;
  }

  /** The sweep added or corrected this record: no webhook told us (#32, counted by #34). */
  async recordSweepFind(f: { timeActivityId: string; kind: "segment" | "break"; userId: number }, now: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sweep_finds (time_activity_id, kind, user_id, found_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (time_activity_id) DO UPDATE SET found_at = excluded.found_at`,
      )
      .bind(f.timeActivityId, f.kind, f.userId, now)
      .run();
  }

  /**
   * The Compliance Form setting is `formId` now (#30). When it has changed
   * since last seen, every Shift still needing a form accepts the new one as
   * well as the ones it had: someone mid-Shift at a switch may submit either,
   * the form they were told about or the new one. Shifts recorded from now on
   * take only the new one (`recordSegment`). A deleted Shift learns it too, as
   * it may be restored (#156), and so does one too late to check, as it may stop
   * being so (#169). Safe to repeat and to overlap.
   * Returns whether it had changed.
   */
  async noteComplianceForm(formId: number): Promise<boolean> {
    const seen = await this.state("compliance_form_id");
    if (seen === formId) return false;
    await this.db.batch([
      ...(seen === null
        ? []
        : [
            this.db
              .prepare(
                `UPDATE shifts SET form_ids = json_insert(form_ids, '$[#]', ?1)
                 WHERE status IN (${NEEDS_FORM}, 'too_late') AND credited_submission_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM json_each(shifts.form_ids) WHERE value = ?1)`,
              )
              .bind(formId),
          ]),
      this.db
        .prepare(
          "INSERT INTO worker_state (key, value) VALUES ('compliance_form_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .bind(formId),
    ]);
    return seen !== null;
  }

  /** The blocks in force (#34). */
  async blocks(): Promise<BlockRow[]> {
    const rows = await this.db
      .prepare("SELECT block, since, setting, checked_at FROM blocks ORDER BY block")
      .all<{ block: Block; since: number; setting: string | null; checked_at: number }>();
    return rows.results.map((r) => ({ block: r.block, since: r.since, setting: r.setting, checkedAt: r.checked_at }));
  }

  /** Something stops work until the client fixes it (#34). A block already in force keeps its start. */
  async block(block: Block, now: number, setting: string | null): Promise<void> {
    await this.db
      .prepare("INSERT OR IGNORE INTO blocks (block, since, setting, checked_at) VALUES (?, ?, ?, ?)")
      .bind(block, now, setting, now)
      .run();
  }

  /** The block was probed and is still in force. */
  async blockChecked(block: Block, now: number): Promise<void> {
    await this.db.prepare("UPDATE blocks SET checked_at = ? WHERE block = ?").bind(now, block).run();
  }

  /** Lift the block. `true` for the one caller that lifted it, so only one run skips what's overdue. */
  async unblock(block: Block): Promise<boolean> {
    const r = await this.db.prepare("DELETE FROM blocks WHERE block = ?").bind(block).run();
    return r.meta.changes === 1;
  }

  /**
   * The Shifts whose Reminder or Escalation was due at or before `cutoff`
   * and hasn't gone out (#34), with when it was due.
   */
  async overdueShifts(cutoff: number): Promise<(ShiftRow & { dueAt: number })[]> {
    const rows = await this.db
      .prepare(
        `SELECT * FROM shifts WHERE status IN ('grace', 'reminded') AND due_at <= ? AND deleted_at IS NULL
         ORDER BY due_at`,
      )
      .bind(cutoff)
      .all<Record<string, unknown>>();
    return rows.results.map((r) => ({ ...toShift(r), dueAt: Number(r.due_at) }));
  }

  /**
   * The Reminder Tasks whose create or tick DM was due at or before `cutoff`
   * and hasn't gone out (#34).
   */
  async overdueTaskSends(cutoff: number): Promise<ReminderTaskRow[]> {
    const rows = await this.db
      .prepare(
        `${TASK_SELECT}
         WHERE t.due_at <= ? AND ((t.state = 'pending' AND t.task_id IS NULL) OR (t.state = 'open' AND t.tick = 'ticked'))
         ORDER BY t.due_at`,
      )
      .bind(cutoff)
      .all<Record<string, unknown>>();
    return rows.results.map(toTask);
  }

  /**
   * The task board `from` was gone, and `to` replaces it (#34): Reminder
   * Tasks not yet created go there. Created ones stay where they are.
   */
  async moveUncreatedTasks(from: string, to: string): Promise<void> {
    await this.db
      .prepare("UPDATE reminder_tasks SET board_id = ? WHERE board_id = ? AND task_id IS NULL AND state = 'pending'")
      .bind(to, from)
      .run();
  }

  /** Skip a send that was overdue when a block lifted (#34): recorded, never sent. */
  async recordSkipped(u: Undelivered): Promise<void> {
    await this.#undelivered(u).run();
  }

  /** What the lost-webhook alert reads, over the `windowSeconds` before `now` (#34). */
  async webhookHealth(now: number, windowSeconds: number): Promise<WebhookHealth> {
    const from = now - windowSeconds;
    const r = await this.db
      .prepare(
        `SELECT (SELECT MAX(received_at) FROM webhook_deliveries WHERE webhook = ?2) AS last_delivery,
                (SELECT COUNT(DISTINCT COALESCE(ss.shift_id, f.time_activity_id))
                 FROM sweep_finds f LEFT JOIN shift_segments ss ON ss.time_activity_id = f.time_activity_id
                 WHERE f.kind = 'segment' AND f.found_at > ?1) AS missed,
                (SELECT MIN(created_at) FROM shifts) AS watching_since`,
      )
      .bind(from, CLOCK_OUTS)
      .first<{ last_delivery: number | null; missed: number; watching_since: number | null }>();
    return {
      lastDelivery: r?.last_delivery ?? null,
      missed: r?.missed ?? 0,
      watchingSince: r?.watching_since ?? null,
    };
  }

  /**
   * Delete finished records from `cutoff` or before (#145), up to `limit`
   * Shifts and `limit` of each other record. Safe to repeat and to overlap.
   *
   * - A Shift goes with its segments, deleted or not, send claims and Reminder Task. It's
   *   finished once submitted, escalated or too late, and not still clocked in
   *   or on a break, or once deleted; and with no Reminder Task still to close.
   * - It's aged by when it ended: the later of its end and its last
   *   clock-out, as one credited while open never gets an end of its own. A
   *   deleted one with no end is aged by its deletion. One that was credited
   *   also waits as long after that, so its submission can't count again.
   * - A manual break stays while its user has a Shift not yet done that began
   *   by `cutoff`, or while a Shift is still on it: the break may be what that
   *   Shift ends in. One never ended is aged by its start.
   * - A remembered delete (#151) is aged by its event time.
   * - The last clock-out delivery stays, for {@link webhookHealth}.
   */
  async cleanUp(cutoff: number, limit: number): Promise<CleanupCounts> {
    // In one batch, so nothing can change a Shift between choosing and deleting it:
    // `removing` is never seen outside it.
    const markFinishedShifts = this.db
      .prepare(
        `UPDATE shifts SET status = 'removing' WHERE id IN (
           SELECT s.id FROM shifts s
           LEFT JOIN (SELECT shift_id, MAX(start_at) AS start_at, MAX(end_at) AS end_at FROM shift_segments GROUP BY shift_id) seg ON seg.shift_id = s.id
           WHERE CASE WHEN s.deleted_at IS NOT NULL THEN COALESCE(s.end_at, s.deleted_at) <= ?1
                      ELSE s.status IN (${FINISHED})
                           AND NOT EXISTS (SELECT 1 FROM shift_segments o WHERE o.shift_id = s.id AND o.end_at IS NULL)
                           AND NOT EXISTS (SELECT 1 FROM manual_breaks b
                                           WHERE b.user_id = s.user_id AND b.start_at = ${BREAK_AFTER("s.user_id", "seg")} AND b.end_at IS NULL)
                           AND MAX(COALESCE(s.end_at, seg.end_at), COALESCE(seg.end_at, s.end_at)) <= ?1 END
             AND COALESCE(s.credited_at, 0) <= ?1
             AND NOT EXISTS (SELECT 1 FROM reminder_tasks t WHERE t.shift_id = s.id AND t.state IN (${TASK_ACTIVE}))
           LIMIT ?2)`,
      )
      .bind(cutoff, limit);
    const deleteWithShift = (table: string) =>
      this.db.prepare(`DELETE FROM ${table} WHERE shift_id IN (SELECT id FROM shifts WHERE status = 'removing')`);
    const deleteOld = (table: string, key: string, where: string) =>
      this.db.prepare(`DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} WHERE ${where} LIMIT ?2)`).bind(cutoff, limit);
    const [deliveries, breaks, deletes, finds, undelivered, , , , , , shifts] = await this.db.batch([
      deleteOld(
        "webhook_deliveries",
        "dedupe_key",
        `received_at <= ?1 AND NOT (webhook = '${CLOCK_OUTS}'
           AND received_at = (SELECT MAX(received_at) FROM webhook_deliveries WHERE webhook = '${CLOCK_OUTS}'))`,
      ),
      deleteOld(
        "manual_breaks",
        "time_activity_id",
        `COALESCE(end_at, start_at) <= ?1
         AND user_id NOT IN (SELECT user_id FROM shifts
                             WHERE status IN (${UNCHECKED}, 'reminded') AND deleted_at IS NULL AND start_at <= ?1)
         AND NOT (end_at IS NULL AND EXISTS (
           SELECT 1 FROM shifts s JOIN shift_segments ss ON ss.shift_id = s.id
           WHERE s.user_id = manual_breaks.user_id AND ${MEETS("ss", "manual_breaks")}
             AND manual_breaks.start_at = ${BREAK_AFTER("s.user_id", "ss")}))`,
      ),
      deleteOld("deleted_records", "time_activity_id", "event_at <= ?1"),
      deleteOld("sweep_finds", "time_activity_id", "found_at <= ?1"),
      deleteOld("undelivered", "send_key", "cleared_at <= ?1"),
      markFinishedShifts,
      deleteWithShift("send_claims"),
      // The Shift last: its Reminder Task and segments refer to it.
      deleteWithShift("reminder_tasks"),
      deleteWithShift("shift_segments"),
      deleteWithShift("deleted_segments"),
      this.db.prepare("DELETE FROM shifts WHERE status = 'removing'"),
    ]);
    return {
      shifts: shifts!.meta.changes,
      deliveries: deliveries!.meta.changes,
      breaks: breaks!.meta.changes,
      deletes: deletes!.meta.changes,
      finds: finds!.meta.changes,
      undelivered: undelivered!.meta.changes,
    };
  }

  async state(key: StateKey): Promise<number | null> {
    const r = await this.db.prepare("SELECT value FROM worker_state WHERE key = ?").bind(key).first<{ value: number }>();
    return r?.value ?? null;
  }

  async setState(key: StateKey, value: number): Promise<void> {
    await this.db
      .prepare("INSERT INTO worker_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .bind(key, value)
      .run();
  }

  /**
   * The time clocks to sweep are now `ids`: a new one is due at once, a known
   * one keeps its turn, and one no longer listed is dropped. Records the time
   * they were listed.
   */
  /**
   * A sweep read failed (#33): the reads have been failing since now, unless
   * they already were. `status` is its HTTP status, 0 for no response.
   */
  async sweepReadFailed(now: number, status: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("INSERT OR IGNORE INTO worker_state (key, value) VALUES ('read_failing_since', ?)").bind(now),
      this.db
        .prepare("INSERT INTO worker_state (key, value) VALUES ('read_failing_status', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(status),
    ]);
  }

  /** A sweep read worked: the reads aren't failing. */
  async sweepReadOk(): Promise<void> {
    await this.db.prepare("DELETE FROM worker_state WHERE key IN ('read_failing_since', 'read_failing_status')").run();
  }

  async setSweepClocks(ids: number[], now: number): Promise<void> {
    const marks = ids.map(() => "?").join(", ");
    await this.db.batch([
      ids.length === 0
        ? this.db.prepare("DELETE FROM sweep_clocks")
        : this.db.prepare(`DELETE FROM sweep_clocks WHERE time_clock_id NOT IN (${marks})`).bind(...ids),
      ...ids.map((id) => this.db.prepare("INSERT OR IGNORE INTO sweep_clocks (time_clock_id, next_at) VALUES (?, ?)").bind(id, now)),
      this.db
        .prepare(
          "INSERT INTO worker_state (key, value) VALUES ('clocks_listed_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .bind(now),
    ]);
  }

  async sweepClockCount(): Promise<number> {
    const r = await this.db.prepare("SELECT COUNT(*) AS n FROM sweep_clocks").first<{ n: number }>();
    return r?.n ?? 0;
  }

  /**
   * Claim up to `limit` time clocks whose sweep is due, longest waiting first,
   * by moving each one's turn on to `nextAt`. A clock another run claimed is
   * skipped.
   */
  /** A claimed clock wasn't read after all (the run stopped for the minute): it's due again now. */
  async releaseClock(timeClockId: number, now: number): Promise<void> {
    await this.db.prepare("UPDATE sweep_clocks SET next_at = ? WHERE time_clock_id = ?").bind(now, timeClockId).run();
  }

  async takeDueClocks(now: number, limit: number, nextAt: number): Promise<number[]> {
    const due = await this.db
      .prepare("SELECT time_clock_id FROM sweep_clocks WHERE next_at <= ? ORDER BY next_at, time_clock_id LIMIT ?")
      .bind(now, limit)
      .all<{ time_clock_id: number }>();
    const taken: number[] = [];
    for (const r of due.results) {
      const claim = await this.db
        .prepare("UPDATE sweep_clocks SET next_at = ? WHERE time_clock_id = ? AND next_at <= ?")
        .bind(nextAt, r.time_clock_id, now)
        .run();
      if (claim.meta.changes === 1) taken.push(r.time_clock_id);
    }
    return taken;
  }

  #undelivered(u: Undelivered): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT OR IGNORE INTO undelivered
           (send_key, kind, user_id, name, shift_start, shift_tz, outcome, alert, status, failing_since, given_up_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(u.sendKey, u.kind, u.userId, u.name, u.shiftStart, u.shiftTz, u.outcome, u.alert, u.status, u.failingSince, u.givenUpAt);
  }

  #sendDone(claimKey: string, now: number): D1PreparedStatement {
    return this.db.prepare("UPDATE send_claims SET state = 'done', done_at = ? WHERE claim_key = ?").bind(now, claimKey);
  }
}

/** A Reminder Task with its Shift: `WHERE` and the rest follow. */
/** The created task is due to be closed or deleted, whatever its tick says: nothing is left to check. */
const TASK_CLOSING = `(s.deleted_at IS NOT NULL OR s.status = 'submitted' OR s.end_at IS NULL OR s.end_at + ${TASK_LIFETIME_SECONDS} <= ?1)`;

const TASK_SELECT = `SELECT t.board_id, t.task_id, t.title, t.user_ids, t.description, t.tick,
         t.attempts AS task_attempts, t.failing_since AS task_failing_since, s.*
       FROM reminder_tasks t JOIN shifts s ON s.id = t.shift_id`;

function toTask(r: Record<string, unknown>): ReminderTaskRow {
  return {
    shiftId: String(r.id),
    boardId: String(r.board_id),
    task:
      r.task_id === null
        ? null
        : {
            id: String(r.task_id),
            title: String(r.title),
            userIds: JSON.parse(String(r.user_ids)) as number[],
            description: String(r.description ?? ""),
          },
    tick: (r.tick as ReminderTaskRow["tick"]) ?? null,
    shift: { ...toShift(r), deleted: r.deleted_at !== null },
    attempts: Number(r.task_attempts),
    failingSince: r.task_failing_since === null ? null : Number(r.task_failing_since),
  };
}

function toShift(r: Record<string, unknown>): ShiftRow {
  return {
    id: String(r.id),
    userId: Number(r.user_id),
    startAt: Number(r.start_at),
    startTz: String(r.start_tz),
    endAt: r.end_at === null ? null : Number(r.end_at),
    formIds: JSON.parse(String(r.form_ids)) as number[],
    graceEndsAt: r.grace_ends_at === null ? null : Number(r.grace_ends_at),
    restoredAt: r.restored_at === null ? null : Number(r.restored_at),
    status: r.status as ShiftStatus,
    remindedAt: r.reminded_at === null || r.reminded_at === undefined ? null : Number(r.reminded_at),
    attempts: Number(r.attempts ?? 0),
    failingSince: r.failing_since === null || r.failing_since === undefined ? null : Number(r.failing_since),
    held: Number(r.held ?? 0) === 1,
    schedulerShiftId: r.scheduler_shift_id == null ? null : String(r.scheduler_shift_id),
    endedBySchedule: Number(r.ended_by_schedule ?? 0) === 1,
  };
}
