// Mirrors web/src/lib/offsets.ts's REMINDER_OFFSETS. Kept in sync by hand
// since this is a separate deployable with no shared package — if you
// change the offsets in one place, change them in the other too.
export interface ReminderOffset {
  label: string;
  ms: number;
}

export const REMINDER_OFFSETS: ReminderOffset[] = [
  { label: "5h", ms: 5 * 60 * 60 * 1000 },
  { label: "1h", ms: 60 * 60 * 1000 },
  { label: "30m", ms: 30 * 60 * 1000 },
  { label: "10m", ms: 10 * 60 * 1000 },
];

// A task's nextReminderAt is always `deadline - REMINDER_OFFSETS[i].ms`
// for some i (set that way once, at creation, in
// web/src/context/TaskContext.tsx — and never touched by any browser
// client afterwards, see firestore.rules' taskStatusFields()). Matching
// the stored value back to an index, with a small tolerance for
// Firestore's timestamp precision, tells us which offset is firing.
const MATCH_TOLERANCE_MS = 5000;

export function findOffsetIndex(deadlineMs: number, nextReminderAtMs: number): number {
  for (let i = 0; i < REMINDER_OFFSETS.length; i++) {
    const expected = deadlineMs - REMINDER_OFFSETS[i].ms;
    if (Math.abs(expected - nextReminderAtMs) <= MATCH_TOLERANCE_MS) {
      return i;
    }
  }
  return -1;
}

// After firing the offset at `firedIndex`, find the next one that isn't
// already in the past — mirrors web/src/lib/offsets.ts's own skip-ahead
// logic at task creation. Returns null once none are left.
export function nextOffsetAfter(
  deadlineMs: number,
  nowMs: number,
  firedIndex: number,
): { atMs: number; label: string } | null {
  for (let i = firedIndex + 1; i < REMINDER_OFFSETS.length; i++) {
    const triggerAt = deadlineMs - REMINDER_OFFSETS[i].ms;
    if (triggerAt > nowMs) {
      return { atMs: triggerAt, label: REMINDER_OFFSETS[i].label };
    }
  }
  return null;
}
