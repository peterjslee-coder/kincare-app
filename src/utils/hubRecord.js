// ─── v1.172.0 — the family's review corrects the Hub's record ───
//
// Pete, 12/3: "The checker went back to tagging her as awake when she wasn't. I went through and
// reviewed them all and deleted. Now the report from this morning still says she was up at the
// wrong times… When I review and delete the uptimes, need to update immediately. Otherwise, it's
// going to tell the caregiver bad information when she shows up."
//
// hub_awake (routes/dropIn.js POST /awake) is the record every reader uses: the Nights list, the
// night story, the caregiver's check-in (awake.nightSummary) and the morning "From the InPlace
// Hub" care note. A mark on a saved minute now changes it at once:
//   • "TV / Nothing / Someone else" on a minute it counted → that minute is cut out
//   • "Betty up" on a minute it missed (or a minute filled in between two ups) → put in
//   • the mark taken back → the minute goes back to what the Hub said
// and the leader can cut a whole stretch out of a night ("Wasn't her"), for minutes whose
// pictures are already gone. After any change, a morning note already written is re-worded.

const { v4: uuid } = require("uuid");

const BEFORE_MS = 60000; // a reported minute covers the minute before its report
const AFTER_MS = 5000;   // ...and the few seconds until its picture was saved

const iso = (d) => new Date(d).toISOString();

/** Cut [from, to) out of her stretches. Returns how many rows changed. */
async function carve(db, careRecipientId, from, to) {
  const f = new Date(from), t = new Date(to);
  if (!(t > f)) return 0;
  const rows = await db.prepare(
    "SELECT * FROM hub_awake WHERE care_recipient_id = ? AND ended_at > ? AND started_at < ?"
  ).all(careRecipientId, iso(f), iso(t));
  let n = 0;
  for (const r of rows) {
    const s = new Date(r.started_at), e = new Date(r.ended_at);
    if (s >= f && e <= t) {
      await db.prepare("DELETE FROM hub_awake WHERE id = ?").run(r.id);
    } else if (s < f && e > t) {
      // The middle goes: the row keeps the front, a copy keeps the back. The minute counts stay
      // on both (readers use them as "was there any"), and the back keeps a sighting only if it
      // happened after the cut.
      await db.prepare("UPDATE hub_awake SET ended_at = ? WHERE id = ?").run(iso(f), r.id);
      const lp = r.last_person_at && new Date(r.last_person_at) >= t ? r.last_person_at : null;
      await db.prepare(`INSERT INTO hub_awake (id, care_recipient_id, started_at, ended_at, motion_minutes, voice_minutes, touches,
          person_minutes, talk_minutes, activity_minutes, last_person_at, from_clip_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uuid(), careRecipientId, iso(t), iso(e), r.motion_minutes || 0, r.voice_minutes || 0, r.touches || 0,
          r.person_minutes || 0, r.talk_minutes || 0, r.activity_minutes || 0, lp, r.from_clip_id || null);
    } else if (s < f) {
      await db.prepare("UPDATE hub_awake SET ended_at = ? WHERE id = ?").run(iso(f), r.id);
    } else {
      await db.prepare("UPDATE hub_awake SET started_at = ? WHERE id = ?").run(iso(t), r.id);
    }
    n += 1;
  }
  return n;
}

/** Make sure the minute ending at `at` reads as up; put it in from the minute's signals if not. */
async function ensureUp(db, careRecipientId, clipId, at, signals) {
  const t = new Date(at);
  const f = new Date(t.getTime() - BEFORE_MS);
  const covered = await db.prepare(
    "SELECT 1 FROM hub_awake WHERE care_recipient_id = ? AND started_at <= ? AND ended_at >= ? LIMIT 1"
  ).get(careRecipientId, iso(new Date(f.getTime() + 30000)), iso(new Date(t.getTime() - 30000)));
  if (covered) return 0;
  let s = {};
  try { s = typeof signals === "string" ? JSON.parse(signals) : (signals || {}); } catch { s = {}; }
  // A minute the family says was her counts as seen: they saw her.
  await db.prepare(`INSERT INTO hub_awake (id, care_recipient_id, started_at, ended_at, motion_minutes, voice_minutes, touches,
      person_minutes, talk_minutes, activity_minutes, last_person_at, from_clip_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, NULL, ?)`)
    .run(uuid(), careRecipientId, iso(f), iso(t), s.motion ? 1 : 0, (Number(s.voiceSeconds) || 0) >= 10 ? 1 : 0,
      Math.max(0, Math.floor(Number(s.touches) || 0)), clipId);
  return 1;
}

/**
 * One minute, decided: up (true) or not (false). Takes back whatever an earlier mark on this
 * minute put in, then cuts or puts in. → rows changed.
 */
async function setMinute(db, careRecipientId, { clipId, takenAt, signals, up }) {
  if (!takenAt) return 0;
  let n = 0;
  if (clipId) n += (await db.prepare("DELETE FROM hub_awake WHERE from_clip_id = ? AND care_recipient_id = ?").run(clipId, careRecipientId)).changes || 0;
  const t = new Date(takenAt);
  if (up) n += await ensureUp(db, careRecipientId, clipId, t, signals);
  else n += await carve(db, careRecipientId, new Date(t.getTime() - BEFORE_MS), new Date(t.getTime() + AFTER_MS));
  return n;
}

/**
 * The morning "From the InPlace Hub" note, if one was written today, re-worded to match the
 * record (or removed when there's nothing left worth saying). → "updated" | "removed" | null
 */
async function refreshNightNote(db, careRecipientId) {
  const cr = await db.prepare("SELECT * FROM care_recipients WHERE id = ?").get(careRecipientId);
  if (!cr) return null;
  const { getTodayStringInZone, zonedDateTimeToInstant } = require("./timezone");
  const tz = cr.timezone || "America/New_York";
  const dayStart = zonedDateTimeToInstant(getTodayStringInZone(tz), "00:00", tz);
  const note = await db.prepare(
    "SELECT id, content FROM recipient_notes WHERE care_recipient_id = ? AND note_type = 'hub_night' AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
  ).get(careRecipientId, dayStart.toISOString());
  if (!note) return null;
  const line = await require("./awake").nightSummary(db, cr);
  if (!line) {
    await db.prepare("DELETE FROM recipient_notes WHERE id = ?").run(note.id);
    return "removed";
  }
  const content = `From the InPlace Hub: ${line}`;
  if (content === note.content) return null;
  await db.prepare("UPDATE recipient_notes SET content = ? WHERE id = ?").run(content, note.id);
  return "updated";
}

module.exports = { carve, ensureUp, setMinute, refreshNightNote, BEFORE_MS, AFTER_MS };
