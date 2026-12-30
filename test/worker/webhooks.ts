/**
 * Webhook deliveries as Connecteam sends them. Kept apart from `harness.ts`,
 * which only runs under vitest, so the sandbox can send them too (#175).
 */
import type { FakeSubmission, FakeTask } from "./fake-connecteam.js";

let requests = 0;

/** A `time_activity` delivery as Connecteam sends it (#2). */
export function timeActivity(opts: {
  eventType: "clock_in" | "clock_out" | string;
  userId: number;
  id: string;
  start: number;
  end?: number;
  timezone?: string;
  requestId?: string;
  isAutoClockOut?: boolean;
  /** Links the segment to its Scheduled Shift (#24). */
  schedulerShiftId?: string;
}) {
  const timezone = opts.timezone ?? "Australia/Sydney";
  return {
    requestId: opts.requestId ?? `req-${++requests}`,
    company: "demo",
    eventTimestamp: opts.end ?? opts.start,
    webhookVersion: 1,
    userId: opts.userId,
    timeClockId: 67,
    activityType: "shift",
    eventType: opts.eventType,
    timeActivity: {
      id: opts.id,
      start: { timestamp: opts.start, timezone },
      ...(opts.end !== undefined ? { end: { timestamp: opts.end, timezone } } : {}),
      ...(opts.isAutoClockOut !== undefined ? { isAutoClockOut: opts.isAutoClockOut } : {}),
      ...(opts.schedulerShiftId !== undefined ? { schedulerShiftId: opts.schedulerShiftId } : {}),
      jobId: "job-1",
      shiftAttachments: [],
    },
  };
}

/**
 * A manual break delivery as Connecteam sends it (tested live 2026-10-21, #23):
 * the ordinary events with `activityType: "manual_break"` and the break type's
 * `manualBreakId`. Like any payload, it shows the record as it is when sent, so
 * a `clock_in` may already carry `end`.
 */
export function manualBreak(opts: {
  eventType: "clock_in" | "clock_out" | string;
  userId: number;
  id: string;
  start: number;
  end?: number;
  timezone?: string;
  requestId?: string;
}) {
  const timezone = opts.timezone ?? "Australia/Sydney";
  return {
    requestId: opts.requestId ?? `req-${++requests}`,
    company: "demo",
    eventTimestamp: opts.eventType === "clock_in" ? opts.start : (opts.end ?? opts.start),
    webhookVersion: 1,
    userId: opts.userId,
    timeClockId: 67,
    activityType: "manual_break",
    eventType: opts.eventType,
    timeActivity: {
      id: opts.id,
      start: { timestamp: opts.start, timezone },
      ...(opts.end !== undefined ? { end: { timestamp: opts.end, timezone } } : {}),
      manualBreakId: "lunch-break",
      isAutoClockOut: false,
    },
  };
}

/** A delete delivery: it carries a bare `timeActivityId`, not a `timeActivity` (#2). */
export function deletion(opts: { eventType?: string; userId: number; id: string; at: number; requestId?: string }) {
  return {
    requestId: opts.requestId ?? `req-${++requests}`,
    company: "demo",
    eventTimestamp: opts.at,
    webhookVersion: 1,
    userId: opts.userId,
    timeClockId: 67,
    activityType: "shift",
    eventType: opts.eventType ?? "admin_delete",
    timeActivityId: opts.id,
  };
}

/**
 * A `task_completed` delivery as Connecteam sent it live on 2026-10-24 (#28):
 * `data` is an array, and nothing says who completed the task.
 */
export function taskCompleted(t: FakeTask, at: number, requestId?: string) {
  return {
    requestId: requestId ?? `req-${++requests}`,
    company: "demo",
    activityType: "Task",
    eventTimestamp: at,
    evnetTimestamp: at,
    eventType: "task_completed",
    data: [
      {
        id: t.id,
        taskBoardId: Number(t.boardId) || t.boardId,
        userIds: t.userIds,
        status: "completed",
        title: t.title,
        labelIds: [],
        type: "oneTime",
        isArchived: false,
      },
    ],
    webhookVersion: 1,
  };
}

/** A `form_submission` delivery as Connecteam sends it (#3): the submission sits in `data`. */
export function formSubmission(s: FakeSubmission, eventType = "form_submission", requestId?: string) {
  return {
    requestId: requestId ?? `req-${++requests}`,
    company: "demo",
    activityType: "forms",
    eventType,
    eventTimestamp: s.submissionTimestamp,
    data: {
      submissionTimezone: "Australia/Sydney",
      submissionStartTimestamp: s.submissionTimestamp - 60,
      entryNum: 1,
      isAnonymous: false,
      answers: [],
      ...s,
    },
  };
}
