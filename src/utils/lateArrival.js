/**
 * Late arrival — how far after the booked start a caregiver checked in (v1.168.0).
 *
 * Pete, 11/29, after Faith checked in 1 h 47 min late: "I do want her to understand why the job
 * she accepted said $100 some dollars and the job she's getting paid for is much less than that.
 * It doesn't have to be in your face."
 *
 * Pay already counted from check-in (sessions.js check-out). What was missing was the reason:
 * the receipt called the whole shortfall "Left 0 min early", and the visit sheet showed the
 * smaller number with no explanation. This is the one place the lateness is worked out, so the
 * check-out ledger and the visit sheet cannot disagree.
 *
 * Both are TRUE instants (zonedDateTimeToInstant, not buildDateTimeInZone, whose shifted frame
 * would be off by the server offset): the booked start is built in the care location's zone
 * (CLAUDE.md, Timezone Design Principle) and check_in_time is stored as a real timestamp.
 */
const { zonedDateTimeToInstant } = require("./timezone");

/** Below this, a late check-in is ordinary arrival timing and is not called out. */
const LATE_NOTE_MINUTES = 15;

function bookedStart(session) {
  if (!session || !session.scheduled_date || !session.scheduled_time) return null;
  const dateStr = String(session.scheduled_date instanceof Date
    ? session.scheduled_date.toISOString()
    : session.scheduled_date).split("T")[0];
  const tz = session.care_timezone || "America/New_York";
  const d = zonedDateTimeToInstant(dateStr, String(session.scheduled_time).slice(0, 5), tz);
  return d && !isNaN(d.getTime()) ? d : null;
}

/**
 * Whole minutes between the booked start and check-in, or 0 when on time, early, within
 * LATE_NOTE_MINUTES, or when either time is unknown.
 */
function lateArrivalMinutes(session, checkInTime) {
  const start = bookedStart(session);
  if (!start || !checkInTime) return 0;
  const inAt = new Date(checkInTime);
  if (isNaN(inAt.getTime())) return 0;
  const mins = Math.round((inAt - start) / 60000);
  return mins > LATE_NOTE_MINUTES ? mins : 0;
}

/** "1 h 47 min", "40 min", "2 h" */
function formatMinutes(mins) {
  const m = Math.max(0, Math.round(mins || 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}

module.exports = { lateArrivalMinutes, bookedStart, formatMinutes, LATE_NOTE_MINUTES };
