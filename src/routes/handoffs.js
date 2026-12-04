// ─── /api/handoffs — the note one caregiver leaves the next (v1.154.0) ───
//
// See src/utils/handoff.js for the rule. Who may see a hand-off: the caregiver who wrote it, the
// caregiver it is for, the person's family (owner, care team, shares) and admin. Not every
// caregiver on the team (Pete, 11/23).

const express = require("express");
const { v4: uuid } = require("uuid");
const { getDb } = require("../models/database");
const { authenticate } = require("../middleware/auth");
const { blockWhileImpersonating } = require("../middleware/noImpersonation");
const { sessionAccess, recipientAccess } = require("../utils/access");
const { isTeamOrOwner } = require("../utils/noteVisibility");
const multer = require("multer");
const { nextVisitAfter, buildSnapshot, CONDITIONS, CONDITION_LABELS, HANDOFF_WRITE_WINDOW_MIN } = require("../utils/handoff");
const transcription = require("../utils/transcription"); // module ref, so tests can stand in for the vendor
const { TranscriptionError } = transcription;
const { captureException } = require("../utils/sentry");
const WRITE = { windowMin: HANDOFF_WRITE_WINDOW_MIN };

const router = express.Router();
router.use(authenticate);

const NOTE_MAX = 2000;

function shape(h, { you } = {}) {
  if (!h) return null;
  let snapshot = null;
  try { snapshot = h.snapshot ? JSON.parse(h.snapshot) : null; } catch { snapshot = null; }
  return {
    id: h.id,
    fromSessionId: h.from_session_id,
    toSessionId: h.to_session_id,
    fromFirstName: h.from_first_name || null,
    toFirstName: h.to_first_name || null,
    condition: h.condition || null,
    conditionLabel: h.condition ? (CONDITION_LABELS[h.condition] || h.condition) : null,
    note: h.note || null,
    snapshot,
    skipped: !!h.skipped,
    writtenAt: h.updated_at || h.created_at,
    readAt: h.read_at || null,
    you: you || null,
  };
}

const HANDOFF_SQL = `
  SELECT h.*, fu.first_name AS from_first_name, tu.first_name AS to_first_name
    FROM visit_handoffs h
    LEFT JOIN users fu ON fu.id = h.from_user_id
    LEFT JOIN users tu ON tu.id = h.to_user_id
`;

/** Family, or admin, for the person this visit is for. */
async function isFamilyViewer(db, recipientId, userId) {
  const level = await recipientAccess(db, recipientId, userId);
  if (!level) return false;
  if (level === "admin") return true;
  return isTeamOrOwner(db, recipientId, userId);
}

// ─── GET /api/handoffs/session/:sessionId ───
// For the OUTGOING caregiver: who is next, what her day already says, and her note if written.
// For the INCOMING caregiver: the note written for this visit.
// For the family: both directions for this visit.
router.get("/session/:sessionId", async (req, res) => {
  try {
    const db = await getDb();
    const acc = await sessionAccess(db, req.params.sessionId, req.user.id);
    if (!acc) return res.status(404).json({ error: "Not found" });
    const s = acc.session;
    const family = acc.isAdmin || (!acc.isCaregiver && await isFamilyViewer(db, s.care_recipient_id, req.user.id));
    if (!acc.isCaregiver && !family) return res.status(404).json({ error: "Not found" });

    const outgoing = await db.prepare(`${HANDOFF_SQL} WHERE h.from_session_id = ?`).get(s.id);
    const incoming = await db.prepare(`${HANDOFF_SQL} WHERE h.to_session_id = ? AND h.skipped = 0 ORDER BY h.updated_at DESC LIMIT 1`).get(s.id);

    const out = { incoming: null, outgoing: null, next: null, snapshot: null, conditions: CONDITIONS.map((k) => ({ key: k, label: CONDITION_LABELS[k] })) };
    // A caregiver sees what was left FOR her visit, and what she wrote from it — never the
    // hand-off between two other caregivers.
    if (incoming && (family || incoming.to_user_id === req.user.id)) out.incoming = shape(incoming, { you: incoming.to_user_id === req.user.id ? "to" : null });
    if (outgoing && (family || outgoing.from_user_id === req.user.id)) out.outgoing = shape(outgoing, { you: outgoing.from_user_id === req.user.id ? "from" : null });

    if (acc.isCaregiver && ["confirmed", "in_progress", "completed"].includes(s.status)) {
      const next = await nextVisitAfter(db, s, WRITE);
      if (next) {
        // `soon` = inside the hour, the only case the app asks unprompted (Check Out, the push).
        out.next = { sessionId: next.sessionId, firstName: next.caregiverFirstName, date: next.date, time: next.time, soon: next.soon };
        if (!outgoing) {
          const cr = await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(s.care_recipient_id);
          out.snapshot = await buildSnapshot(db, s, cr?.timezone);
        }
      }
    }
    res.json(out);
  } catch (err) {
    console.error("Hand-off read error:", err);
    res.status(500).json({ error: "Could not load the hand-off" });
  }
});

// ─── POST /api/handoffs/session/:sessionId — write (or Skip) the note ───
router.post("/session/:sessionId", blockWhileImpersonating("write a hand-off"), async (req, res) => {
  try {
    const db = await getDb();
    const acc = await sessionAccess(db, req.params.sessionId, req.user.id);
    if (!acc || !acc.isCaregiver) return res.status(404).json({ error: "Not found" });
    const s = acc.session;
    if (!["in_progress", "completed"].includes(s.status)) {
      return res.status(400).json({ error: "A hand-off is written during or right after your visit" });
    }
    const next = await nextVisitAfter(db, s, WRITE);
    if (!next) return res.status(400).json({ error: "No other caregiver is booked for the next day yet" });

    const skip = !!(req.body && req.body.skip);
    const condition = req.body && CONDITIONS.includes(req.body.condition) ? req.body.condition : null;
    const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, NOTE_MAX) : "";
    if (!skip && !condition && !note) {
      return res.status(400).json({ error: "Tap how they are, or write a line" });
    }
    const cr = await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(s.care_recipient_id);
    const snapshot = skip ? null : JSON.stringify(await buildSnapshot(db, s, cr?.timezone));

    const existing = await db.prepare("SELECT id, skipped FROM visit_handoffs WHERE from_session_id = ?").get(s.id);
    let id = existing?.id;
    if (existing) {
      // A Skip never wipes a note that was sent; a note may replace a Skip.
      if (skip && !existing.skipped) return res.json({ success: true, alreadySent: true });
      await db.prepare(`
        UPDATE visit_handoffs SET to_session_id = ?, to_user_id = ?, condition = ?, note = ?, snapshot = ?,
               skipped = ?, updated_at = NOW()
         WHERE id = ?
      `).run(next.sessionId, next.caregiverUserId, condition, note || null, snapshot, skip ? 1 : 0, id);
    } else {
      id = uuid();
      await db.prepare(`
        INSERT INTO visit_handoffs (id, from_session_id, to_session_id, care_recipient_id, from_user_id, to_user_id,
                                    condition, note, snapshot, skipped)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (from_session_id) DO NOTHING
      `).run(id, s.id, next.sessionId, s.care_recipient_id, req.user.id, next.caregiverUserId,
        condition, note || null, snapshot, skip ? 1 : 0);
    }

    const row = await db.prepare(`${HANDOFF_SQL} WHERE h.id = ?`).get(id);
    res.json({ success: true, handoff: shape(row, { you: "from" }) });

    // v1.175.1 — tell the next caregiver AFTER answering. Tina, 12/4: her note saved and Faith
    // read it, but her phone sat on "Sending…" because this push was awaited before res.json.
    // The note is the thing she is waiting on; the push is a courtesy that can take its time.
    if (!skip && next.caregiverUserId) {
      (async () => {
        try {
          const me = await db.prepare("SELECT first_name FROM users WHERE id = ?").get(req.user.id);
          const { sendPushToUser } = require("./push");
          // No condition or note on the lock screen — those are the PHI.
          await sendPushToUser(next.caregiverUserId, {
            title: `Hand-off from ${me?.first_name || "the caregiver before you"}`,
            body: "Read it before your visit.",
            data: { type: "visit_handoff", sessionId: next.sessionId, page: "dashboard" },
          }, "visit_handoff");
        } catch (e) { /* the note stands whether or not the push lands */ }
      })();
    }
  } catch (err) {
    console.error("Hand-off write error:", err);
    res.status(500).json({ error: "Could not save the hand-off" });
  }
});

// ─── POST /api/handoffs/session/:sessionId/transcribe — say it instead of typing it ───
//
// v1.175.0 — Pete, 12/4: "Add voice text notes to handoff care." Same rule as the appointment
// recorder (src/utils/transcription.js): THE AUDIO IS NEVER WRITTEN — memoryStorage, straight
// to the transcriber, out of scope. This route only returns the words; nothing is saved until
// she reads them in the note box and taps Send, so a bad transcription is hers to fix first.
const HANDOFF_AUDIO_BYTES = 8 * 1024 * 1024; // ~20 minutes at 48 kbps — a hand-off is a minute or two
const uploadHandoffAudio = multer({ storage: multer.memoryStorage(), limits: { fileSize: HANDOFF_AUDIO_BYTES, files: 1 } });

// The caregiver on this visit, checked BEFORE multer buffers anything.
async function mayDictate(req, res, next) {
  try {
    const db = await getDb();
    const acc = await sessionAccess(db, req.params.sessionId, req.user.id);
    if (!acc || !acc.isCaregiver) return res.status(404).json({ error: "Not found" });
    return next();
  } catch (err) {
    captureException(err, { where: "handoffs: dictate gate" });
    return res.status(500).json({ error: "Could not start the recording" });
  }
}

router.post("/session/:sessionId/transcribe", blockWhileImpersonating("dictate a hand-off"), mayDictate, (req, res, next) => {
  uploadHandoffAudio.single("audio")(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "That recording is too long \u2014 keep a hand-off to a few minutes." });
    return res.status(400).json({ error: "The recording didn\u2019t upload. Try again." });
  });
}, async (req, res) => {
  try {
    const f = req.file;
    if (!f || !f.buffer || !f.buffer.length) return res.status(400).json({ error: "No audio received." });
    let text;
    try {
      ({ text } = await transcription.transcribeAudio(f.buffer, f.mimetype, f.originalname || "handoff.webm"));
    } catch (e) {
      // Only our own error type is safe to show; anything else could carry what was said.
      if (e instanceof TranscriptionError) return res.status(e.status || 502).json({ error: e.message });
      throw e;
    }
    res.json({ text: String(text || "").slice(0, NOTE_MAX) });
  } catch (err) {
    captureException(err, { where: "handoffs: transcribe" });
    res.status(500).json({ error: "Could not turn that into text" });
  }
});

// ─── POST /api/handoffs/:id/read — "Got it" from the caregiver it was for ───
router.post("/:id/read", async (req, res) => {
  try {
    const db = await getDb();
    const h = await db.prepare("SELECT id, to_user_id, read_at FROM visit_handoffs WHERE id = ?").get(req.params.id);
    if (!h || h.to_user_id !== req.user.id) return res.status(404).json({ error: "Not found" });
    await db.prepare("UPDATE visit_handoffs SET read_at = NOW() WHERE id = ? AND read_at IS NULL").run(h.id);
    const row = await db.prepare("SELECT read_at FROM visit_handoffs WHERE id = ?").get(h.id);
    res.json({ success: true, readAt: row?.read_at || null });
  } catch (err) {
    console.error("Hand-off read-receipt error:", err);
    res.status(500).json({ error: "Could not mark it read" });
  }
});

module.exports = router;
