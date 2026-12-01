// ─── Back-to-back visits stay covered (v1.171.0) ───
//
// Pete, 12/1 (feedback 43f7c9a6): "When there are back-to-back appointments, and one of the
// appointments changes at start or finish time, and I am prompted to accept it or not, it would
// be helpful to ask the other caregiver with a back-to-back appointment if they would like to
// change their start time to provide continuous coverage as well." Mockup approved the same day.
//
// Tina 9–5, Kay 5–9. Tina asks to end at 3. Accepting that leaves 3–5 with no one, so the family
// is offered (ticked by default) "Also ask Kay to start at 3:00 PM". That ask is an ordinary
// family time change on Kay's visit, marked as a coverage ask: Kay can only say yes or no (never
// "cancel the visit", which would reopen it and could charge a fee), and if she says no or lets
// it lapse, the family gets a Needs-you card for the gap until it is covered or they say the
// family will cover it.
//
// The mirror case is handled the same way: Kay asks to START later (6 instead of 5), and Tina is
// asked to stay until 6.
//
// All times are care-location wall-clock minutes on the visit's own day (CLAUDE.md, timezone
// principle). A change that moves the day, or a window that crosses midnight, is left alone.

const TOUCH_MINUTES = 15; // "back to back": the neighbour starts (or ends) within 15 min of this one
const COVERING = ["confirmed", "in_progress", "pending", "open", "requested"];

function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
function clock(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
const day = (d) => String(d || "").split("T")[0];

/**
 * Pure: given the visit being changed, the change, and the other visits that day, which
 * neighbours would be left with a gap, and what to ask them.
 *   session:  { id, scheduled_time, duration_hours, caregiver_id }
 *   change:   { original_time, original_duration, proposed_time, proposed_duration, dateMoved }
 *   others:   [{ id, scheduled_time, duration_hours, caregiver_id, caregiver_first, caregiver_user_id }]
 * → [{ side: "after"|"before", neighbor, gapStart, gapEnd, ask: { time, duration } }]
 */
function gapsFor(session, change, others) {
  if (!session || !change || change.dateMoved) return [];
  const oS = toMin(change.original_time), nS = toMin(change.proposed_time);
  const oD = Number(change.original_duration), nD = Number(change.proposed_duration);
  if (oS == null || nS == null || !(oD > 0) || !(nD > 0)) return [];
  const oE = oS + Math.round(oD * 60), nE = nS + Math.round(nD * 60);
  if (oE > 1440 || nE > 1440) return [];
  const out = [];
  let after = null, before = null;
  for (const o of others || []) {
    if (!o || o.id === session.id || !o.caregiver_id || o.caregiver_id === session.caregiver_id) continue;
    const s = toMin(o.scheduled_time);
    const d = Number(o.duration_hours);
    if (s == null || !(d > 0)) continue;
    const e = s + Math.round(d * 60);
    if (e > 1440) continue;
    // Ends earlier, and the next visit started where this one used to end.
    if (nE < oE && Math.abs(s - oE) <= TOUCH_MINUTES && s > nE && (!after || Math.abs(s - oE) < Math.abs(after.s - oE))) {
      after = { o, s, e, d };
    }
    // Starts later, and the previous visit ended where this one used to start.
    if (nS > oS && Math.abs(e - oS) <= TOUCH_MINUTES && e < nS && (!before || Math.abs(e - oS) < Math.abs(before.e - oS))) {
      before = { o, s, e, d };
    }
  }
  if (after) {
    out.push({
      side: "after", neighbor: after.o, gapStart: clock(nE), gapEnd: clock(after.s),
      ask: { time: clock(nE), duration: Math.round((after.e - nE) / 60 * 100) / 100 },
    });
  }
  if (before) {
    out.push({
      side: "before", neighbor: before.o, gapStart: clock(before.e), gapEnd: clock(nS),
      ask: { time: before.o.scheduled_time, duration: Math.round((nS - before.s) / 60 * 100) / 100 },
    });
  }
  return out;
}

/** The other visits that day which could be asked: confirmed, with a caregiver, nothing pending. */
async function neighbors(db, session) {
  return db.prepare(`
    SELECT cs.id, cs.scheduled_time, cs.duration_hours, cs.caregiver_id,
           cu.first_name AS caregiver_first, cp.user_id AS caregiver_user_id
    FROM care_sessions cs
    JOIN caregiver_profiles cp ON cp.id = cs.caregiver_id
    JOIN users cu ON cu.id = cp.user_id
    WHERE cs.care_recipient_id = ? AND cs.scheduled_date::text LIKE ? AND cs.id <> ?
      AND cs.status = 'confirmed' AND cs.pending_time_change_id IS NULL
  `).all(session.care_recipient_id, `${day(session.scheduled_date)}%`, session.id);
}

/** gapsFor, reading the day's other visits. `session` needs care_recipient_id and scheduled_date. */
async function coverageGaps(db, session, proposal) {
  if (!session || !proposal || !session.care_recipient_id) return [];
  const from = day(proposal.original_date || session.scheduled_date);
  const to = day(proposal.proposed_date || from);
  if (from !== to) return [];
  const others = await neighbors(db, session);
  return gapsFor(session, { ...proposal, dateMoved: false }, others);
}

/**
 * Is any minute of [gapStart, gapEnd) on that day still without a visit? Booked, requested or
 * open visits all count as covering it: the family has acted.
 */
async function gapStillOpen(db, careRecipientId, date, gapStart, gapEnd) {
  const a = toMin(gapStart), b = toMin(gapEnd);
  if (a == null || b == null || b <= a) return false;
  const rows = await db.prepare(`
    SELECT scheduled_time, duration_hours FROM care_sessions
    WHERE care_recipient_id = ? AND scheduled_date::text LIKE ? AND status IN (${COVERING.map(() => "?").join(",")})
  `).all(careRecipientId, `${day(date)}%`, ...COVERING);
  const spans = rows.map((r) => {
    const s = toMin(r.scheduled_time);
    return s == null ? null : [s, s + Math.round((Number(r.duration_hours) || 0) * 60)];
  }).filter(Boolean).sort((x, y) => x[0] - y[0]);
  let at = a;
  for (const [s, e] of spans) {
    if (s > at) break;
    if (e > at) at = e;
    if (at >= b) return false;
  }
  return at < b;
}

module.exports = { TOUCH_MINUTES, toMin, clock, gapsFor, coverageGaps, gapStillOpen, neighbors };
