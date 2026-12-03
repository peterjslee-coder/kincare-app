// ─── /api/admin/hub-check — checking what a Hub counts as "up" (v1.164.1) ───
//
// Pete, 11/26: "Don't over complicate it. Put it in admin or something behind a passkey. I can
// review there." Mounted after /api/admin, so the admin router's authentication, admin check and
// network/passkey gate run first (server.js). The rules — 7 days at most, each saved minute gone
// within 72 hours, bytes in R2 only, a "Checking" mark on the Hub — are in utils/hubReview.js.

const express = require("express");
const { getDb } = require("../models/database");
const { authenticate, requireAdmin } = require("../middleware/auth");
const { checkAdmin, logAdminAction } = require("./admin/shared");
const { captureException } = require("../utils/sentry");
const R = require("../utils/hubReview");
const D = require("../utils/dropIn");
const { parseSimpleMode } = require("../utils/simpleMode");

const router = express.Router();
router.use(authenticate, checkAdmin, requireAdmin);

async function state(db, cr) {
  const c = await R.current(db, cr.id);
  const { parseSimpleMode } = require("../utils/simpleMode");
  const hub = parseSimpleMode(cr.simple_mode).hub || {};
  return {
    id: cr.id, firstName: cr.first_name, lastName: cr.last_name || "",
    hubOn: !!hub.on, noticing: await D.mayNotice(db, cr.id),
    on: !!c, startedAt: c ? c.created_at : null, endsAt: c ? c.ends_at : null, startedBy: c ? c.signer_name : null,
    days: R.REVIEW_DAYS, hours: R.CLIP_HOURS,
  };
}

// GET / — every recipient with a Hub turned on
router.get("/", async (req, res) => {
  try {
    const db = await getDb();
    const rows = await db.prepare(
      "SELECT id, first_name, last_name, simple_mode FROM care_recipients WHERE simple_mode IS NOT NULL AND simple_mode::text LIKE '%\"hub\"%' ORDER BY first_name"
    ).all();
    const out = [];
    for (const cr of rows) { const s = await state(db, cr); if (s.hubOn) out.push(s); }
    res.json({ hubs: out });
  } catch (err) {
    captureException(err, { where: "hubCheck: list" });
    res.status(500).json({ error: "Couldn't load the Hubs" });
  }
});

async function load(db, id) {
  return db.prepare("SELECT id, first_name, last_name, simple_mode FROM care_recipients WHERE id = ?").get(id);
}

// GET /:id — state and the saved minutes
router.get("/:id", async (req, res) => {
  try {
    const db = await getDb();
    const cr = await load(db, req.params.id);
    if (!cr) return res.status(404).json({ error: "Not found" });
    const clips = await R.listClips(db, cr.id);
    const marks = await db.prepare("SELECT clip_id, verdict, counted, signals, inferred FROM hub_review_marks WHERE care_recipient_id = ? ORDER BY created_at").all(cr.id);
    const byClip = {};
    const between = {};
    const T0 = require("../utils/hubTuning");
    for (const m of marks) if (m.clip_id) { byClip[m.clip_id] = T0.verdictOf({ verdict: m.verdict, counted: !!m.counted }); between[m.clip_id] = !!m.inferred; }
    // v1.171.0 — markBetween: filled in from the "up" marks either side, not tapped.
    for (const c of clips) { c.mark = byClip[c.id] || null; c.markBetween = !!(c.mark && between[c.id]); }
    const T = require("../utils/hubTuning");
    const tuning = parseSimpleMode(cr.simple_mode).hub.tuning || T.cleanTuning(null);
    const parsed = marks.map((m) => { let g = {}; try { g = JSON.parse(m.signals || "{}"); } catch { g = {}; } return { verdict: m.verdict, counted: !!m.counted, signals: g }; });
    const filledIn = marks.filter((m) => m.inferred).length;
    res.json({ ...(await state(db, cr)), clips, tuning, defaults: T.DEFAULTS, filledIn, fillMaxMinutes: T.FILL_MAX_MINUTES, ...T.suggestions(parsed, tuning) });
  } catch (err) {
    captureException(err, { where: "hubCheck: get" });
    res.status(500).json({ error: "Couldn't load that" });
  }
});

// POST /:id/start — turn checking on for REVIEW_DAYS
router.post("/:id/start", async (req, res) => {
  try {
    const db = await getDb();
    const cr = await load(db, req.params.id);
    if (!cr) return res.status(404).json({ error: "Not found" });
    if (!(await D.mayNotice(db, cr.id))) return res.status(409).json({ error: "Noticing is off for this Hub (drop-in consent and Notice when up)." });
    const me = await db.prepare("SELECT first_name, last_name FROM users WHERE id = ?").get(req.user.id);
    const name = `${(me && me.first_name) || ""} ${(me && me.last_name) || ""}`.trim() || "Admin";
    await R.sign(db, cr, req.user, "admin", name,
      `Turned on from Admin by ${name} to check what the Hub counts as ${cr.first_name || "them"} being up. ` +
      `For ${R.REVIEW_DAYS} days, each minute it notices something it saves one picture and about 15 seconds of sound. ` +
      `Only admins can see or play them; each is deleted when reviewed and always within ${R.CLIP_HOURS} hours. The Hub shows a "Checking" mark while it is on.`);
    await logAdminAction(req, "hub_check_started", "care_recipient", cr.id, { days: R.REVIEW_DAYS });
    await D.audit(db, cr.id, req.user.id, "hub_review_signed", `${name} turned on checking from Admin for ${R.REVIEW_DAYS} days`, { by: "admin" });
    res.status(201).json(await state(db, cr));
  } catch (err) {
    captureException(err, { where: "hubCheck: start" });
    res.status(500).json({ error: "Couldn't turn it on" });
  }
});

// POST /:id/stop — off, and everything saved is deleted
router.post("/:id/stop", async (req, res) => {
  try {
    const db = await getDb();
    const cr = await load(db, req.params.id);
    if (!cr) return res.status(404).json({ error: "Not found" });
    const deleted = await R.withdraw(db, cr.id, req.user.id);
    await logAdminAction(req, "hub_check_stopped", "care_recipient", cr.id, { deleted });
    res.json({ ...(await state(db, cr)), deleted });
  } catch (err) {
    captureException(err, { where: "hubCheck: stop" });
    res.status(500).json({ error: "Couldn't stop it" });
  }
});

// POST /:id/delete — "Reviewed — delete these"
router.post("/:id/delete", async (req, res) => {
  try {
    const db = await getDb();
    const cr = await load(db, req.params.id);
    if (!cr) return res.status(404).json({ error: "Not found" });
    const deleted = await R.deleteClips(db, cr.id);
    await logAdminAction(req, "hub_check_deleted", "care_recipient", cr.id, { deleted });
    res.json({ deleted });
  } catch (err) {
    captureException(err, { where: "hubCheck: delete" });
    res.status(500).json({ error: "Couldn't delete them" });
  }
});

// ─── v1.167.0 — marks and tuning (utils/hubTuning.js): suggest, then confirm ───
// v1.170.0 — what the minute really was: Betty up, someone else, the TV, or nothing.
const VERDICTS = new Set(require("../utils/hubTuning").VERDICTS);

// v1.171.0 — the minutes between two "up" marks, filled in (hubTuning.fillBetween). Recomputed
// from the person's own marks after every mark, so taking a mark back takes its fill-ins with it.
// Only fill-ins on minutes still saved are touched: once a clip is deleted its mark is training
// data and stays.
async function refillBetween(db, careRecipientId, userId) {
  const T = require("../utils/hubTuning");
  const clips = await db.prepare("SELECT id, taken_at FROM hub_review_clips WHERE care_recipient_id = ?").all(careRecipientId);
  const own = await db.prepare(
    "SELECT clip_id, verdict, counted FROM hub_review_marks WHERE care_recipient_id = ? AND clip_id IS NOT NULL AND inferred = FALSE"
  ).all(careRecipientId);
  const marks = {};
  for (const m of own) marks[m.clip_id] = T.verdictOf({ verdict: m.verdict, counted: !!m.counted });
  const fill = new Set(T.fillBetween(clips.map((c) => ({ id: c.id, takenAt: c.taken_at })), marks));
  const { v4 } = require("uuid");
  await db.transaction(async (tx) => {
    const live = clips.map((c) => c.id);
    if (live.length) {
      await tx.prepare(
        `DELETE FROM hub_review_marks WHERE care_recipient_id = ? AND inferred = TRUE AND clip_id IN (${live.map(() => "?").join(",")})`
      ).run(careRecipientId, ...live);
    }
    for (const id of fill) {
      const clip = await tx.prepare("SELECT counted, signals, taken_at FROM hub_review_clips WHERE id = ?").get(id);
      if (!clip) continue;
      await tx.prepare(
        "INSERT INTO hub_review_marks (id, care_recipient_id, clip_id, marked_by, verdict, counted, signals, inferred, taken_at) VALUES (?, ?, ?, ?, 'up', ?, ?, TRUE, ?) ON CONFLICT DO NOTHING"
      ).run(v4(), careRecipientId, id, userId, !!clip.counted, clip.signals, clip.taken_at);
    }
  });
  return fill.size;
}

// v1.172.0 — after a mark: every minute whose answer may have changed (the one marked, and any
// filled in or un-filled between "up" marks) is set to what the family now says, or back to
// what the Hub said when no one says otherwise (utils/hubRecord.js).
async function correctRecord(db, careRecipientId, clipId, filledBefore, filledAfter) {
  const H = require("../utils/hubRecord");
  const T = require("../utils/hubTuning");
  const ids = new Set([clipId]);
  for (const id of filledBefore) if (!filledAfter.has(id)) ids.add(id);
  for (const id of filledAfter) if (!filledBefore.has(id)) ids.add(id);
  let corrected = 0;
  for (const id of ids) {
    const c = await db.prepare("SELECT id, counted, signals, taken_at FROM hub_review_clips WHERE id = ? AND care_recipient_id = ?").get(id, careRecipientId);
    if (!c) continue;
    const m = await db.prepare("SELECT verdict, counted FROM hub_review_marks WHERE clip_id = ?").get(id);
    const said = m ? T.verdictOf({ verdict: m.verdict, counted: !!m.counted }) : null;
    const up = said ? said === "up" : !!c.counted;
    corrected += await H.setMinute(db, careRecipientId, { clipId: id, takenAt: c.taken_at, signals: c.signals, up });
  }
  const note = corrected ? await H.refreshNightNote(db, careRecipientId) : null;
  return { corrected, note };
}

// POST /:id/clips/:clipId/mark { verdict: "up" | "other" | "tv" | "nothing" | null }
router.post("/:id/clips/:clipId/mark", async (req, res) => {
  try {
    const db = await getDb();
    const clip = await db.prepare("SELECT id, counted, signals, taken_at FROM hub_review_clips WHERE id = ? AND care_recipient_id = ?").get(req.params.clipId, req.params.id);
    if (!clip) return res.status(404).json({ error: "That minute was already deleted" });
    const verdict = req.body && req.body.verdict;
    const clearing = verdict === null || verdict === undefined;
    if (!clearing && !VERDICTS.has(verdict)) return res.status(400).json({ error: "Unknown mark" });
    const filledIds = async () => new Set((await db.prepare(
      "SELECT clip_id FROM hub_review_marks WHERE care_recipient_id = ? AND inferred = TRUE AND clip_id IS NOT NULL"
    ).all(req.params.id)).map((r) => r.clip_id));
    const filledBefore = await filledIds();
    // Only once the new mark is known to be good does the old one go (a fill-in included).
    await db.prepare("DELETE FROM hub_review_marks WHERE clip_id = ?").run(clip.id);
    if (!clearing) {
      await db.prepare("INSERT INTO hub_review_marks (id, care_recipient_id, clip_id, marked_by, verdict, counted, signals, inferred, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?, FALSE, ?)")
        .run(require("uuid").v4(), req.params.id, clip.id, req.user.id, verdict, !!clip.counted, clip.signals, clip.taken_at);
    }
    // v1.171.0 — the minutes between "up" marks follow.
    let filled = 0;
    try { filled = await refillBetween(db, req.params.id, req.user.id); }
    catch (e) { captureException(e, { where: "hubCheck: fill between" }); }
    // v1.172.0 — Pete, 12/3: the record follows the marks at once, so the Nights list, the
    // caregiver's check-in and the morning note stop saying she was up when she wasn't.
    let corrected = 0, note = null;
    try { ({ corrected, note } = await correctRecord(db, req.params.id, clip.id, filledBefore, await filledIds())); }
    catch (e) { captureException(e, { where: "hubCheck: correct record" }); }
    res.json({ mark: clearing ? null : verdict, filled, corrected, note });
  } catch (err) {
    captureException(err, { where: "hubCheck: mark" });
    res.status(500).json({ error: "Couldn't save that" });
  }
});

// POST /:id/tuning { change: { personMin?, motionNearPerson?, soundNearPerson?, talkCounts?, activityCounts? } } | { reset: true }
router.post("/:id/tuning", async (req, res) => {
  try {
    const db = await getDb();
    const cr = await db.prepare("SELECT id, first_name, simple_mode, linked_user_id FROM care_recipients WHERE id = ?").get(req.params.id);
    if (!cr) return res.status(404).json({ error: "Not found" });
    const T = require("../utils/hubTuning");
    let v = {};
    try { v = cr.simple_mode ? JSON.parse(cr.simple_mode) : {}; } catch { v = {}; }
    v.hub = v.hub && typeof v.hub === "object" ? v.hub : {};
    const before = T.cleanTuning(v.hub.tuning);
    const change = req.body && req.body.change && typeof req.body.change === "object" ? req.body.change : {};
    const allowed = {};
    for (const k of Object.keys(T.DEFAULTS)) if (k in change) allowed[k] = change[k];
    const after = req.body && req.body.reset === true ? T.cleanTuning(null) : T.cleanTuning({ ...before, ...allowed });
    v.hub.tuning = after;
    await db.prepare("UPDATE care_recipients SET simple_mode = ?, updated_at = NOW() WHERE id = ?").run(JSON.stringify(v), cr.id);
    await logAdminAction(req, "hub_tuning_changed", "care_recipient", cr.id, { before, after });
    // The Hub reloads to pick it up (the same nudge as Refresh the Hub).
    if (cr.linked_user_id) require("../utils/callRegistry").emitToUser(cr.linked_user_id, "hub_refresh", {});
    res.json({ tuning: after });
  } catch (err) {
    captureException(err, { where: "hubCheck: tuning" });
    res.status(500).json({ error: "Couldn't change that" });
  }
});

// GET /:id/clips/:clipId/:part — the picture or the sound
router.get("/:id/clips/:clipId/:part", async (req, res) => {
  try {
    const db = await getDb();
    const col = req.params.part === "photo" ? "photo_ref" : req.params.part === "audio" ? "audio_ref" : null;
    if (!col) return res.status(404).json({ error: "Not found" });
    const row = await db.prepare(`SELECT ${col} AS ref FROM hub_review_clips WHERE id = ? AND care_recipient_id = ? AND expires_at > NOW()`).get(req.params.clipId, req.params.id);
    if (!row || !row.ref) return res.status(404).json({ error: "Not found" });
    const data = await require("../utils/storage").resolveFileData(row.ref);
    const m = data && String(data).match(/^data:([^;,]+)[^,]*;base64,(.+)$/s);
    if (!m) return res.status(404).json({ error: "Not found" });
    res.set("Content-Type", m[1]);
    res.set("Cache-Control", "private, no-store");
    res.send(Buffer.from(m[2], "base64"));
  } catch (err) {
    captureException(err, { where: "hubCheck: media" });
    res.status(500).json({ error: "Couldn't load that" });
  }
});

module.exports = router;
