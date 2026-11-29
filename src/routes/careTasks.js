/**
 * Care Tasks — flexible recurring care-task engine (v1.99.0).
 *
 * Medication tracking is the first use case ("give Betty her evening
 * medication, nightly 7pm, watch her take it"), but the engine is
 * deliberately task-agnostic: bathroom visits, baths, meals, check-ins.
 *
 * Model (see Care_Tasks_Plan_2026-07-22.md):
 *  - care_tasks            → the definition (what/when/how often/who's on it)
 *  - care_task_occurrences → one row per due instance; THE record of what was
 *                            done and what wasn't. Lazily materialized here
 *                            and by the server poller (idempotent via UNIQUE).
 *  - care_task_helpers     → remembered manual "who did it" names per
 *                            recipient (people who aren't app users).
 *
 * Deliberate non-goals (legal line): no dosage advice, no interaction
 * warnings, no medical guidance of any kind. We record that care happened.
 */
const express = require("express");
const { can, CAP } = require("../utils/capabilities");
const { v4: uuid } = require("uuid");
const { getDb } = require("../models/database");
const { authenticate } = require("../middleware/auth");
const { captureException } = require("../utils/sentry");
const { getTodayStringInZone, zonedDateTimeToInstant } = require("../utils/timezone");
const { isDueOn, validateTaskInput, taskTimes } = require("../utils/careTaskSchedule");

const router = express.Router();
router.use(authenticate);

const { blockWhileImpersonating } = require("../middleware/noImpersonation"); // v1.107.5
const { settleOccurrenceNotices, dueTimeLabel } = require("../utils/careTaskNotices"); // v1.112.2
const DEFAULT_TZ = "America/New_York";

// ─── Access control (same pattern as notes.js / careRecipients.js) ───
async function hasAccess(db, recipientId, userId) {
  const user = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(userId);
  if (user?.is_admin) return "admin";
  const owned = await db.prepare(
    "SELECT id FROM care_recipients WHERE id = ? AND family_user_id = ?"
  ).get(recipientId, userId);
  if (owned) return "owner";
  const shared = await db.prepare(
    "SELECT permission, capabilities FROM care_recipient_shares WHERE care_recipient_id = ? AND shared_with_user_id = ?"
  ).get(recipientId, userId);
  // v1.105.78 — return the capability LIST, not the level. can() accepts either, so the
  // canManage/canCheckOff guards below work for both shapes during the transition.
  if (shared) return require("../utils/capabilities").capabilitiesFor(shared.capabilities, shared.permission);
  const teamMember = await db.prepare(`
    SELECT ctm.role FROM care_team_members ctm
    JOIN care_teams ct ON ctm.care_team_id = ct.id
    WHERE ct.care_recipient_id = ? AND ctm.user_id = ?
  `).get(recipientId, userId);
  if (teamMember) return teamMember.role === "leader" ? "edit" : "member";
  const assignedCg = await db.prepare(`
    SELECT cs.id FROM care_sessions cs
    JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
    WHERE cs.care_recipient_id = ? AND cp.user_id = ?
      AND cs.status IN ('confirmed', 'in_progress')
    LIMIT 1
  `).get(recipientId, userId);
  if (assignedCg) return "member";
  return null;
}

// Manage (create/edit/pause) = owner, admin, edit/leader, or full share.
const canManage = (access) => Array.isArray(access) ? can(access, CAP.MANAGE) : ["owner", "admin", "edit", "full"].includes(access);
// ─── v1.105.165 — appointments, without the keys to everything ───
//
// Pete: "new categoy of access for care team members: the ability to schedule appointments."
//
// Care events were gated on canManage, which is also "edit the care profile and delete any
// task". So putting cardiology on Tuesday required being trusted with the entire record.
// SCHEDULE_EVENTS is that permission on its own; MANAGE still implies it, so nobody who could
// add an appointment yesterday loses it today.
const canScheduleEvents = (access) => Array.isArray(access)
  ? (can(access, CAP.SCHEDULE_EVENTS) || can(access, CAP.MANAGE))
  : ["owner", "admin", "edit", "full"].includes(access);
// Check off = anyone with access at all — any team member, shared user, or
// assigned caregiver can record that care happened (Pete's rule: "Peggy
// watched her take it, I'm logging it").
// v1.105.78 — this was `(access) => !!access`: ANY share, including a plain 'view', could tick
// off a medication task. A guard that reads like a permission check and admits everyone is the
// same shape as the vacuous predicates in v1.105.77.
//
// It now asks for the capability. The legacy mapping still grants CHECK_TASKS to 'view', so
// nobody loses access the day this ships — but a share created with the new invite UI can
// withhold it, which is the point: Peggy is granted medication tasks deliberately, Julia is not.
const canCheckOff = (caps) => can(caps, CAP.CHECK_TASKS);
const canSeeTasks = (caps) => can(caps, CAP.READ_TASKS);

// ─── Shared helpers ───

function taskTz(task, recipientTz) {
  return task.tz || recipientTz || DEFAULT_TZ;
}

// Idempotently create the occurrence row for `dateStr` if the task is due.
// v1.100.0: due_at is a TRUE instant (zonedDateTimeToInstant, not the
// shifted-frame buildDateTimeInZone) — the poller and the client both
// compare it against the real clock. The old frame-mixed value made due
// pushes fire 4h early on Railway's UTC server.
async function materializeOccurrence(db, task, recipientTz, dateStr) {
  if (!isDueOn(task, dateStr)) return;
  const tz = taskTz(task, recipientTz);
  // v1.105.147 — one row per TIME, not per day. `taskTimes` returns [due_time] for every task
  // written before this existed, so a single-dose task materializes exactly as it always did.
  const times = taskTimes(task);
  for (let slot = 0; slot < times.length; slot += 1) {
    const dueAt = zonedDateTimeToInstant(dateStr, times[slot], tz);
    await db.prepare(`
      INSERT INTO care_task_occurrences (id, task_id, due_date, due_at, slot_index)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (task_id, due_date, slot_index) DO NOTHING
    `).run(uuid(), task.id, dateStr, dueAt.toISOString(), slot);
    // Self-heal: pending rows created before the frame fix (or after a
    // due_time edit that raced) get their due_at corrected in place. Scoped to the SLOT —
    // without that, a task with three times would rewrite all three to whichever time ran last.
    await db.prepare(
      "UPDATE care_task_occurrences SET due_at = ? WHERE task_id = ? AND due_date = ? AND slot_index = ? AND status = 'pending' AND due_at <> ?"
    ).run(dueAt.toISOString(), task.id, dateStr, slot, dueAt.toISOString());
  }
  // Times removed from the task: drop the pending rows they left behind. Done and skipped
  // rows stay — they are the record that care happened, and history is never rewritten.
  await db.prepare(
    "DELETE FROM care_task_occurrences WHERE task_id = ? AND due_date = ? AND status = 'pending' AND slot_index >= ?"
  ).run(task.id, dateStr, times.length);
}

// Care recipients this user can see tasks for (owner + shares + team member).
// v1.107.5 — plus the recipient of a visit the user is working TODAY (Pete, 9/15: "I want
// Tina to be able to complete those tasks ... Tina sees the events below the 'in progress'
// card"). hasAccess already let an assigned caregiver check a task off; the list endpoints
// never showed her one to check. Those rows carry viaVisit so callers can keep her window
// to today: she is there for the visit, not for Betty's calendar.
async function accessibleRecipients(db, userId) {
  const rows = await db.prepare(`
    SELECT DISTINCT cr.id, cr.first_name, cr.last_name, cr.family_user_id, cr.timezone
    FROM care_recipients cr
    LEFT JOIN care_recipient_shares s
      ON s.care_recipient_id = cr.id AND s.shared_with_user_id = ?
    LEFT JOIN care_teams ct ON ct.care_recipient_id = cr.id
    LEFT JOIN care_team_members ctm
      ON ctm.care_team_id = ct.id AND ctm.user_id = ?
    WHERE cr.family_user_id = ? OR s.id IS NOT NULL OR ctm.id IS NOT NULL
  `).all(userId, userId, userId);
  const seen = new Set(rows.map((r) => r.id));
  const visits = await db.prepare(`
    SELECT cr.id, cr.first_name, cr.last_name, cr.family_user_id, cr.timezone,
           cs.status, cs.scheduled_date, cs.scheduled_time, cs.duration_hours
    FROM care_sessions cs
    JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
    JOIN care_recipients cr ON cr.id = cs.care_recipient_id
    WHERE cp.user_id = ? AND cs.status IN ('confirmed', 'in_progress')
    ORDER BY cs.scheduled_date ASC
  `).all(userId);
  const byId = new Map();
  for (const v of visits) {
    if (seen.has(v.id)) continue;
    const today = getTodayStringInZone(v.timezone || DEFAULT_TZ);
    // An in-progress visit counts whatever its date (an overnight that began yesterday).
    if (v.status !== "in_progress" && v.scheduled_date !== today) continue;
    let row = byId.get(v.id);
    if (!row) {
      row = { id: v.id, first_name: v.first_name, last_name: v.last_name,
        family_user_id: v.family_user_id, timezone: v.timezone, viaVisit: true, shifts: [] };
      byId.set(v.id, row);
      rows.push(row);
    }
    row.shifts.push({ date: v.scheduled_date, time: v.scheduled_time,
      durationHours: Number(v.duration_hours) || 0, status: v.status });
  }
  return rows;
}

// v1.107.5 — hasAccess admits a caregiver on ANY booked visit, so Friday's caregiver could
// have checked off Tuesday's pills. Visit-only access means today's list, today's visit.
// Returns an error string to refuse with, or null.
async function visitDayGate(db, userId, occ, access) {
  if (access === "admin") return null;
  const mine = (await accessibleRecipients(db, userId)).find((r) => r.id === occ.care_recipient_id);
  if (!mine) return "Access denied";
  if (mine.viaVisit && occ.due_date !== getTodayStringInZone(mine.timezone || DEFAULT_TZ)) {
    return "You can check off tasks on the day of your visit";
  }
  return null;
}

// Everyone on the "team" for a recipient: the owner + care team members.
// Used for the who-did-it picker and by the poller for escalation fan-out.
async function teamUserIds(db, recipientId) {
  const rows = await db.prepare(`
    SELECT DISTINCT u.id, u.first_name, u.last_name, u.role, u.roles
    FROM users u
    WHERE u.id IN (
      SELECT family_user_id FROM care_recipients WHERE id = ?
      UNION
      SELECT ctm.user_id FROM care_team_members ctm
      JOIN care_teams ct ON ctm.care_team_id = ct.id
      WHERE ct.care_recipient_id = ?
      UNION
      SELECT shared_with_user_id FROM care_recipient_shares WHERE care_recipient_id = ?
    ) AND COALESCE(u.is_active, 1) = 1
  `).all(recipientId, recipientId, recipientId);
  return rows;
}

// v1.107.5 — the caregiver(s) working this person's visit on `dateStr`. Pete: "want the option
// to select a caretaker today (tina). She's not selectable right now." They join the
// who-did-it / whose-turn picker for that day only; teamUserIds (and so escalation) is unchanged.
async function visitCaregiversOn(db, recipientId, dateStr) {
  return db.prepare(`
    SELECT DISTINCT u.id, u.first_name, u.last_name, u.role, u.roles
    FROM care_sessions cs
    JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
    JOIN users u ON u.id = cp.user_id
    WHERE cs.care_recipient_id = ?
      AND (cs.status = 'in_progress' OR (cs.status = 'confirmed' AND cs.scheduled_date = ?))
      AND COALESCE(u.is_active, 1) = 1
  `).all(recipientId, dateStr);
}

async function pickerPeople(db, recipientId, dateStr) {
  const team = await teamUserIds(db, recipientId);
  const ids = new Set(team.map((m) => m.id));
  for (const c of await visitCaregiversOn(db, recipientId, dateStr)) {
    if (!ids.has(c.id)) { ids.add(c.id); team.push({ ...c, visitCaregiver: true }); }
  }
  return team;
}

// Whether `userId` belongs on this occurrence's picker: the care team, or a caregiver working a
// visit on the occurrence's day. (hasAccess alone admits a caregiver booked for any day.)
async function onPickerFor(db, occ, userId) {
  const day = String(occ.due_date).slice(0, 10);
  return (await pickerPeople(db, occ.care_recipient_id, day)).some((m) => m.id === userId);
}

// v1.99.2 — Pete's rule (7/22): task notices are FAMILY-ONLY for now.
// Caregiver-role users can still check tasks off and be attributed, but they
// don't receive due/escalation pushes until the caregiver-side surface ships.
// A user with a family or care_for role anywhere in their roles list (e.g.
// Pete = family+caregiver) still gets notified.
function isFamilyNotifiable(member) {
  const FAMILY_ROLES = ["family", "care_for"];
  if (FAMILY_ROLES.includes(member.role)) return true;
  try {
    const roles = JSON.parse(member.roles || "[]");
    return Array.isArray(roles) && roles.some((r) => FAMILY_ROLES.includes(r));
  } catch {
    return false;
  }
}

async function helpersFor(db, recipientId) {
  return db.prepare(
    "SELECT id, name FROM care_task_helpers WHERE care_recipient_id = ? ORDER BY last_used_at DESC LIMIT 12"
  ).all(recipientId);
}

// ─── GET /api/care-tasks/today ───
// Today's occurrences across every recipient the user can access, with the
// attribution picker data (team members + remembered helpers) per recipient.
// Materializes on read so the list is correct even if the poller hasn't
// ticked since a task was created.
router.get("/today", async (req, res) => {
  try {
    const db = await getDb();
    const recipients = await accessibleRecipients(db, req.user.id);
    const groups = [];
    for (const cr of recipients) {
      const tasks = await db.prepare(
        "SELECT * FROM care_tasks WHERE care_recipient_id = ? AND is_active = 1 AND archived_at IS NULL"
      ).all(cr.id);
      if (tasks.length === 0) continue;
      const today = getTodayStringInZone(cr.timezone || DEFAULT_TZ);
      for (const t of tasks) await materializeOccurrence(db, t, cr.timezone, today);
      const rows = await db.prepare(`
        SELECT o.*, t.title, t.task_type, t.details, t.due_time, t.due_times,
               /* v1.105.191 — tonight's person wins over the task's default person */
               COALESCE(o.assigned_user_id, t.assigned_user_id) AS assigned_user_id,
               t.assigned_user_id AS task_assigned_user_id,
               o.assigned_user_id AS occ_assigned_user_id,
               t.grace_minutes, au.first_name AS assignee_first_name,
               cu.first_name AS completed_by_first_name, cu.last_name AS completed_by_last_name
        FROM care_task_occurrences o
        JOIN care_tasks t ON o.task_id = t.id
        LEFT JOIN users au ON au.id = COALESCE(o.assigned_user_id, t.assigned_user_id)
        LEFT JOIN users cu ON o.completed_by_user_id = cu.id
        WHERE t.care_recipient_id = ? AND o.due_date = ?
        ORDER BY o.due_at ASC
      `).all(cr.id, today);
      // v1.105.147 — `due_time` on the join is the task's FIRST time. For a task due three
      // times a day that would label every dose "8:00 AM", which is worse than no label: it
      // is a screen telling you the evening dose is the morning one. Each row carries its own.
      const occurrences = rows.map((o) => {
        const times = taskTimes({ due_times: o.due_times, due_time: o.due_time });
        const slot = Number(o.slot_index) || 0;
        return { ...o, occ_time: times[slot] || o.due_time, slot_count: times.length };
      });
      // v1.138.0 — a dose with no one picked for it belongs to the caregiver on shift at that
      // time (src/utils/medShift.js). Derived here, never stored: move the visit, the dose moves.
      let shiftAware = occurrences;
      if (occurrences.some((o) => o.task_type === "medication")) {
        const { applyShift, shiftSessions } = require("../utils/medShift");
        shiftAware = applyShift(occurrences, await shiftSessions(db, cr.id, today), today);
      }
      if (occurrences.length === 0) continue;
      groups.push({
        careRecipientId: cr.id,
        recipientName: `${cr.first_name} ${cr.last_name}`.trim(),
        recipientFirstName: cr.first_name,
        timezone: cr.timezone || DEFAULT_TZ,
        today,
        occurrences: shiftAware,
        teamMembers: await pickerPeople(db, cr.id, today),
        helpers: await helpersFor(db, cr.id),
      });
    }
    return res.json({ groups });
  } catch (err) {
    captureException(err);
    console.error("Care tasks /today error:", err.message);
    return res.status(500).json({ error: "Failed to load today's tasks" });
  }
});

// ─── GET /api/care-tasks/recipient/:recipientId ───
// Task definitions for one recipient + a 14-day adherence strip each,
// plus picker data. Powers the Care Tasks card on the recipient profile.
router.get("/recipient/:recipientId", async (req, res) => {
  try {
    const db = await getDb();
    const access = await hasAccess(db, req.params.recipientId, req.user.id);
    if (!access) return res.status(403).json({ error: "Access denied" });
    // v1.105.78 — seeing Betty's medication schedule is its own grant. A helper who is on the
    // team to leave a note and record a visit does not get the health record thrown in.
    if (!canSeeTasks(access)) return res.status(403).json({ error: "Access denied" });
    const allTasks = await db.prepare(`
      SELECT t.*, au.first_name AS assignee_first_name, au.last_name AS assignee_last_name,
             ar.first_name AS archived_by_first_name
      FROM care_tasks t
      LEFT JOIN users au ON t.assigned_user_id = au.id
      LEFT JOIN users ar ON t.archived_by = ar.id
      WHERE t.care_recipient_id = ?
      ORDER BY t.is_active DESC, t.due_time ASC, t.created_at ASC
    `).all(req.params.recipientId);
    // v1.109.3 — archived tasks come back in their own list, newest first. They are history,
    // not a to-do: no adherence strip, no reminders, nothing to check off.
    const tasks = allTasks.filter((t) => !t.archived_at);
    const archived = allTasks.filter((t) => t.archived_at)
      .sort((a, b) => String(b.archived_at).localeCompare(String(a.archived_at)));
    for (const t of tasks) {
      t.recent = await db.prepare(`
        SELECT due_date, status, completed_by_name, completed_by_user_id
        FROM care_task_occurrences WHERE task_id = ?
        ORDER BY due_date DESC LIMIT 14
      `).all(t.id);
    }
    return res.json({
      tasks,
      archived,
      canManage: canManage(access),
      teamMembers: await pickerPeople(db, req.params.recipientId,
        getTodayStringInZone((await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(req.params.recipientId))?.timezone || DEFAULT_TZ)),
      helpers: await helpersFor(db, req.params.recipientId),
    });
  } catch (err) {
    captureException(err);
    console.error("Care tasks list error:", err.message);
    return res.status(500).json({ error: "Failed to load tasks" });
  }
});

// ─── POST /api/care-tasks ─── create a task definition
router.post("/", async (req, res) => {
  try {
    const db = await getDb();
    const { care_recipient_id } = req.body || {};
    if (!care_recipient_id) return res.status(400).json({ error: "care_recipient_id required" });
    const access = await hasAccess(db, care_recipient_id, req.user.id);
    if (!canManage(access)) return res.status(403).json({ error: "Only the family owner or care team leaders can create tasks" });

    const { errors, grace, rec, type } = validateTaskInput(req.body);
    if (errors.length) return res.status(400).json({ error: errors[0], errors });

    if (req.body.assigned_user_id) {
      const assigneeAccess = await hasAccess(db, care_recipient_id, req.body.assigned_user_id);
      if (!assigneeAccess) return res.status(400).json({ error: "Assignee must be on the care team" });
    }

    let details = null;
    if (req.body.details && typeof req.body.details === "object") {
      details = JSON.stringify(req.body.details).slice(0, 2000);
    }

    const cr = await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(care_recipient_id);
    const id = uuid();
    // v1.105.147 — the list is the truth; due_time is its first entry, kept because the
    // reminder poller, the admin views and the history strip all still read it.
    const times = taskTimes(req.body);
    await db.prepare(`
      INSERT INTO care_tasks (id, care_recipient_id, created_by, title, task_type, details,
        recurrence, recurrence_days, due_time, due_times, tz, start_date, end_date, assigned_user_id, grace_minutes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, care_recipient_id, req.user.id, String(req.body.title).trim(), type, details,
      rec, rec === "days" ? String(req.body.recurrence_days).toLowerCase() : null,
      times[0], JSON.stringify(times), cr?.timezone || null, req.body.start_date, req.body.end_date || null,
      req.body.assigned_user_id || null, grace
    );
    const task = await db.prepare("SELECT * FROM care_tasks WHERE id = ?").get(id);
    // Materialize today immediately so it shows up in Next Up without waiting
    // for the poller (but never in the past: if due_time already passed today,
    // the row is still created — pending until checked or rolled to missed).
    const today = getTodayStringInZone(taskTz(task, cr?.timezone));
    await materializeOccurrence(db, task, cr?.timezone, today);
    return res.status(201).json({ task });
  } catch (err) {
    captureException(err);
    console.error("Care task create error:", err.message);
    return res.status(500).json({ error: "Failed to create task" });
  }
});

// ─── PUT /api/care-tasks/:id ─── edit definition (never rewrites history)
router.put("/:id", async (req, res) => {
  try {
    const db = await getDb();
    const task = await db.prepare("SELECT * FROM care_tasks WHERE id = ?").get(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const access = await hasAccess(db, task.care_recipient_id, req.user.id);
    if (!canManage(access)) return res.status(403).json({ error: "Only the family owner or care team leaders can edit tasks" });

    const merged = { ...task, ...req.body };
    const { errors, grace, rec, type } = validateTaskInput(merged);
    if (errors.length) return res.status(400).json({ error: errors[0], errors });
    if (req.body.assigned_user_id) {
      const assigneeAccess = await hasAccess(db, task.care_recipient_id, req.body.assigned_user_id);
      if (!assigneeAccess) return res.status(400).json({ error: "Assignee must be on the care team" });
    }
    let details = task.details;
    if (req.body.details !== undefined) {
      details = req.body.details && typeof req.body.details === "object"
        ? JSON.stringify(req.body.details).slice(0, 2000) : null;
    }
    const isActive = req.body.is_active === undefined ? task.is_active : (req.body.is_active ? 1 : 0);
    const times = taskTimes(req.body.due_times !== undefined ? req.body : merged);
    await db.prepare(`
      UPDATE care_tasks SET title = ?, task_type = ?, details = ?, recurrence = ?,
        recurrence_days = ?, due_time = ?, due_times = ?, start_date = ?, end_date = ?,
        assigned_user_id = ?, grace_minutes = ?, is_active = ?, updated_at = NOW()
      WHERE id = ?
    `).run(
      String(merged.title).trim(), type, details, rec,
      rec === "days" ? String(merged.recurrence_days).toLowerCase() : null,
      times[0], JSON.stringify(times), merged.start_date, merged.end_date || null,
      req.body.assigned_user_id === undefined ? task.assigned_user_id : (req.body.assigned_user_id || null),
      grace, isActive, task.id
    );
    const updated = await db.prepare("SELECT * FROM care_tasks WHERE id = ?").get(task.id);
    // Reflect schedule changes in today's not-yet-actioned occurrence.
    const cr = await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(task.care_recipient_id);
    const tz = taskTz(updated, cr?.timezone);
    const today = getTodayStringInZone(tz);
    if (updated.is_active && isDueOn(updated, today)) {
      // v1.105.147 — materializeOccurrence now does the whole reconciliation per slot: create
      // what is missing, correct the times that moved, drop the pending rows for times that
      // were removed. The blanket UPDATE that used to follow it set EVERY pending row of the
      // day to one due_at, which with three doses would have collapsed them onto each other.
      await materializeOccurrence(db, updated, cr?.timezone, today);
    } else {
      // No longer due today (paused, rescheduled, or ended) — drop the
      // pending row so it doesn't linger in Next Up. Done/skipped rows stay.
      await db.prepare(
        "DELETE FROM care_task_occurrences WHERE task_id = ? AND due_date = ? AND status = 'pending'"
      ).run(updated.id, today);
    }
    return res.json({ task: updated });
  } catch (err) {
    captureException(err);
    console.error("Care task update error:", err.message);
    return res.status(500).json({ error: "Failed to update task" });
  }
});

// ─── DELETE /api/care-tasks/:id ─── deactivate (history is never deleted)
router.delete("/:id", async (req, res) => {
  try {
    const db = await getDb();
    const task = await db.prepare("SELECT * FROM care_tasks WHERE id = ?").get(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const access = await hasAccess(db, task.care_recipient_id, req.user.id);
    if (!canManage(access)) return res.status(403).json({ error: "Only the family owner or care team leaders can remove tasks" });
    // v1.109.3 — archive, don't delete. This used to set is_active = 0, which is exactly what
    // Pause does, so a finished course sat on the list forever looking like one on hold. The
    // task leaves the list; every occurrence stays, because that is the record of who did what.
    await db.prepare(
      "UPDATE care_tasks SET is_active = 0, archived_at = COALESCE(archived_at, NOW()), archived_by = COALESCE(archived_by, ?), updated_at = NOW() WHERE id = ?"
    ).run(req.user.id, task.id);
    await db.prepare(
      "DELETE FROM care_task_occurrences WHERE task_id = ? AND status = 'pending' AND due_date >= ?"
    ).run(task.id, getTodayStringInZone(DEFAULT_TZ));
    return res.json({ success: true, archived: true });
  } catch (err) {
    captureException(err);
    console.error("Care task delete error:", err.message);
    return res.status(500).json({ error: "Failed to remove task" });
  }
});

// ─── POST /api/care-tasks/:id/restore — v1.109.3 ───
// Back onto the list, paused, so nothing starts reminding people the moment it returns.
router.post("/:id/restore", async (req, res) => {
  try {
    const db = await getDb();
    const task = await db.prepare("SELECT * FROM care_tasks WHERE id = ?").get(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const access = await hasAccess(db, task.care_recipient_id, req.user.id);
    if (!canManage(access)) return res.status(403).json({ error: "Only the family owner or care team leaders can restore tasks" });
    await db.prepare(
      "UPDATE care_tasks SET archived_at = NULL, archived_by = NULL, is_active = 0, updated_at = NOW() WHERE id = ?"
    ).run(task.id);
    return res.json({ success: true, restored: true });
  } catch (err) {
    captureException(err);
    return res.status(500).json({ error: "Failed to restore that task" });
  }
});

// ─── GET /api/care-tasks/:id/history — v1.109.3 ───
//
// Pete: "it's a great idea to archive and be able to see how long or who did what previously."
// How long it ran, how often it was done, who did it, and the record itself.
router.get("/:id/history", async (req, res) => {
  try {
    const db = await getDb();
    const task = await db.prepare(`
      SELECT t.*, ar.first_name AS archived_by_first_name
        FROM care_tasks t LEFT JOIN users ar ON ar.id = t.archived_by
       WHERE t.id = ?
    `).get(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const access = await hasAccess(db, task.care_recipient_id, req.user.id);
    if (!access || !canSeeTasks(access)) return res.status(403).json({ error: "Access denied" });

    const rows = await db.prepare(`
      SELECT o.id, o.due_date, o.due_at, o.slot_index, o.status, o.completed_at, o.note,
             o.completed_by_name, cu.first_name AS completed_by_first_name, cu.last_name AS completed_by_last_name
        FROM care_task_occurrences o
        LEFT JOIN users cu ON cu.id = o.completed_by_user_id
       WHERE o.task_id = ?
       ORDER BY o.due_at DESC
       LIMIT 400
    `).all(task.id);

    const counts = { done: 0, skipped: 0, missed: 0, pending: 0 };
    const byPerson = new Map();
    for (const r of rows) {
      if (counts[r.status] !== undefined) counts[r.status] += 1;
      if (r.status !== "done") continue;
      const who = r.completed_by_name
        || (r.completed_by_first_name ? `${r.completed_by_first_name} ${(r.completed_by_last_name || "")[0] || ""}`.trim() : "someone on the team");
      byPerson.set(who, (byPerson.get(who) || 0) + 1);
    }
    const dates = rows.map((r) => String(r.due_date).slice(0, 10)).sort();
    const answered = counts.done + counts.skipped + counts.missed;

    return res.json({
      task: {
        id: task.id, title: task.title, task_type: task.task_type, details: task.details,
        recurrence: task.recurrence, due_time: task.due_time, due_times: task.due_times,
        start_date: task.start_date, end_date: task.end_date, is_active: !!task.is_active,
        archived_at: task.archived_at, archived_by_first_name: task.archived_by_first_name,
      },
      summary: {
        firstDue: dates[0] || null,
        lastDue: dates[dates.length - 1] || null,
        days: dates.length ? Math.round((Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) - Date.parse(`${dates[0]}T00:00:00Z`)) / 86400000) + 1 : 0,
        ...counts,
        answered,
        doneRate: answered ? Math.round((counts.done / answered) * 100) : null,
        people: [...byPerson.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      },
      occurrences: rows.map((r) => ({
        id: r.id, dueDate: r.due_date, dueAt: r.due_at, slot: r.slot_index, status: r.status,
        completedAt: r.completed_at, note: r.note,
        by: r.completed_by_name
          || (r.completed_by_first_name ? `${r.completed_by_first_name} ${(r.completed_by_last_name || "")[0] || ""}`.trim() : null),
      })),
    });
  } catch (err) {
    captureException(err);
    console.error("Care task history error:", err.message);
    return res.status(500).json({ error: "Failed to load that task's history" });
  }
});

// ─── POST /api/care-tasks/occurrences/:id/check ───
// The check-off. Body: { status: 'done'|'skipped', completed_by_user_id? |
// completed_by_name?, note? }. Defaults: done, by the tapper.
router.post("/occurrences/:id/check", blockWhileImpersonating("check off a care task"), async (req, res) => {
  try {
    const db = await getDb();
    const occ = await db.prepare(`
      SELECT o.*, t.care_recipient_id, t.title, t.task_type
      FROM care_task_occurrences o JOIN care_tasks t ON o.task_id = t.id
      WHERE o.id = ?
    `).get(req.params.id);
    if (!occ) return res.status(404).json({ error: "Occurrence not found" });
    const access = await hasAccess(db, occ.care_recipient_id, req.user.id);
    if (!canCheckOff(access)) return res.status(403).json({ error: "Access denied" });
    const gate = await visitDayGate(db, req.user.id, occ, access);
    if (gate) return res.status(403).json({ error: gate });
    if (occ.status === "done" || occ.status === "skipped") {
      return res.status(409).json({ error: "Already checked off", occurrence: occ });
    }

    const status = req.body?.status === "skipped" ? "skipped" : "done";
    let byUserId = req.body?.completed_by_user_id || null;
    let byName = (req.body?.completed_by_name || "").trim().slice(0, 80) || null;
    if (byUserId && byName) byName = null; // user attribution wins
    if (!byUserId && !byName) byUserId = req.user.id; // default: the tapper did it
    if (byUserId) {
      const memberAccess = await hasAccess(db, occ.care_recipient_id, byUserId);
      if (!memberAccess || !(await onPickerFor(db, occ, byUserId))) return res.status(400).json({ error: "That person isn't on the care team" });
    }
    const note = (req.body?.note || "").trim().slice(0, 1000) || null;

    // Two people tapping the same dose: the second gets 409, not a silent overwrite of who did it.
    const upd = await db.prepare(`
      UPDATE care_task_occurrences
      SET status = ?, completed_at = NOW(), recorded_by = ?,
          completed_by_user_id = ?, completed_by_name = ?, note = ?
      WHERE id = ? AND status NOT IN ('done', 'skipped')
    `).run(status, req.user.id, byUserId, byName, note, occ.id);
    if (!upd || upd.changes !== 1) {
      const now = await db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occ.id);
      return res.status(409).json({ error: "Already checked off", occurrence: now });
    }

    // Remember manual helpers so the picker pre-fills them next time.
    if (byName) {
      await db.prepare(`
        INSERT INTO care_task_helpers (id, care_recipient_id, name)
        VALUES (?, ?, ?)
        ON CONFLICT (care_recipient_id, name) DO UPDATE SET last_used_at = NOW()
      `).run(uuid(), occ.care_recipient_id, byName);
    }

    // A free-text observation is real care-notes material — it joins the
    // ground-truth notes stream (iPAi cardinal rule: human-recorded raw data).
    // The check-off itself does NOT spam notes; the occurrence row is the record.
    if (note) {
      let who = byName;
      if (!who) {
        const u = await db.prepare("SELECT first_name, last_name FROM users WHERE id = ?").get(byUserId);
        who = u ? `${u.first_name} ${u.last_name}`.trim() : "care team";
      }
      await db.prepare(`
        INSERT INTO recipient_notes (id, care_recipient_id, author_id, content, note_type)
        VALUES (?, ?, ?, ?, 'task')
      `).run(uuid(), occ.care_recipient_id, req.user.id,
        `[${occ.title}${status === "skipped" ? " — skipped" : ""}, by ${who}] ${note}`);
    }

    // Timeline event for the family owner's activity feed.
    try {
      const cr = await db.prepare("SELECT family_user_id, first_name FROM care_recipients WHERE id = ?").get(occ.care_recipient_id);
      let whoLabel = byName;
      if (!whoLabel) {
        const u = await db.prepare("SELECT first_name FROM users WHERE id = ?").get(byUserId);
        whoLabel = u?.first_name || "Care team";
      }
      await db.prepare(`
        INSERT INTO activity_feed (id, family_user_id, care_recipient_id, event_type, title, message, metadata)
        VALUES (?, ?, ?, 'care_task', ?, ?, ?)
      `).run(uuid(), cr.family_user_id, occ.care_recipient_id,
        status === "done" ? `✓ ${occ.title}` : `— ${occ.title} skipped`,
        `${whoLabel} ${status === "done" ? "completed this" : "skipped this"} for ${cr.first_name}.`,
        JSON.stringify({ occurrenceId: occ.id, taskId: occ.task_id, status }));
    } catch (feedErr) { /* non-critical */ }

    // v1.112.2 — the "not checked off" question (and the due nudge) about this one is answered.
    await settleOccurrenceNotices(db, occ.id);

    const updated = await db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occ.id);
    return res.json({ occurrence: updated });
  } catch (err) {
    captureException(err);
    console.error("Care task check-off error:", err.message);
    return res.status(500).json({ error: "Failed to check off task" });
  }
});

// ─── POST /api/care-tasks/occurrences/:id/undo ─── mistakes happen
// ─── POST /api/care-tasks/occurrences/:id/assign ─── { userId | null }
//
// v1.105.191. Pete: "I want a way to assign the task we're waiting on (mom's meds tonight) to
// Daniel. or sara. it defaults to me and if I open it and select dan, my only option in the
// 'needs you' pane is to complete the task or skip." The sheet's picker was "who DID it"; this
// is "who WILL do it" — for tonight only. The task's default person is untouched, so tomorrow
// it is Pete's again. null hands it back to the default. The new person is told.
router.post("/occurrences/:id/assign", async (req, res) => {
  try {
    const db = await getDb();
    const occ = await db.prepare(`
      SELECT o.*, t.care_recipient_id, t.title, t.assigned_user_id AS task_assigned_user_id, t.tz,
             cr.first_name AS recipient_first_name, cr.timezone AS recipient_tz
      FROM care_task_occurrences o
      JOIN care_tasks t ON o.task_id = t.id
      JOIN care_recipients cr ON cr.id = t.care_recipient_id
      WHERE o.id = ?
    `).get(req.params.id);
    if (!occ) return res.status(404).json({ error: "Occurrence not found" });
    const access = await hasAccess(db, occ.care_recipient_id, req.user.id);
    if (!canCheckOff(access)) return res.status(403).json({ error: "Access denied" });
    if (occ.status === "done" || occ.status === "skipped") {
      return res.status(409).json({ error: "Already checked off", occurrence: occ });
    }
    const userId = req.body?.userId ? String(req.body.userId) : null;
    if (userId) {
      const theirs = await hasAccess(db, occ.care_recipient_id, userId);
      if (!theirs || !canCheckOff(theirs)) return res.status(400).json({ error: "That person can't check off tasks for this care recipient" });
      if (!(await onPickerFor(db, occ, userId))) return res.status(400).json({ error: "That caregiver isn't working a visit that day" });
    }
    await db.prepare("UPDATE care_task_occurrences SET assigned_user_id = ? WHERE id = ?").run(userId, occ.id);

    const effective = userId || occ.task_assigned_user_id || null;
    let assigneeName = null;
    if (effective) {
      const u = await db.prepare("SELECT id, first_name FROM users WHERE id = ?").get(effective);
      assigneeName = u ? u.first_name : null;
      if (u && u.id !== req.user.id) {
        try {
          const handedBy = await db.prepare("SELECT first_name FROM users WHERE id = ?").get(req.user.id);
          const tz = taskTz({ tz: occ.tz }, occ.recipient_tz);
          const when = new Date(occ.due_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
          const { sendPushToUser } = require("./push");
          // No title, no medication name — the lock screen rule from v1.105.39.
          sendPushToUser(u.id, {
            title: "It's your turn tonight",
            body: `${handedBy ? handedBy.first_name : "Someone"} handed you something due at ${when} for ${occ.recipient_first_name}. Tap to see it.`,
            data: { type: "care_task_due", page: "dashboard", occurrenceId: occ.id, taskId: occ.task_id, careRecipientId: occ.care_recipient_id },
          }, "care_task").catch(() => {});
        } catch (e) { /* the handoff stands whether or not the push does */ }
      }
    }
    return res.json({ success: true, assignedUserId: effective, assigneeFirstName: assigneeName, occurrenceId: occ.id });
  } catch (err) {
    captureException(err);
    console.error("Care task assign error:", err.message);
    return res.status(500).json({ error: "Failed to hand off" });
  }
});

// ─── POST /api/care-tasks/occurrences/:id/done-by ─── { completed_by_user_id | completed_by_name }
// v1.169.0 — Pete, 11/29: "the 'meds today' ... to change who gave to mom doesn't go anywhere."
// A dose already checked off could only be undone and re-checked, and the sheet that opened on it
// sent a second check-off that 409'd and quietly changed nothing. This corrects WHO gave it and
// leaves the status, the time and the note alone. Same gates as undo.
router.post("/occurrences/:id/done-by", blockWhileImpersonating("change who did a care task"), async (req, res) => {
  try {
    const db = await getDb();
    const occ = await db.prepare(`
      SELECT o.*, t.care_recipient_id FROM care_task_occurrences o
      JOIN care_tasks t ON o.task_id = t.id WHERE o.id = ?
    `).get(req.params.id);
    if (!occ) return res.status(404).json({ error: "Occurrence not found" });
    const access = await hasAccess(db, occ.care_recipient_id, req.user.id);
    if (!canCheckOff(access)) return res.status(403).json({ error: "Access denied" });
    const gate = await visitDayGate(db, req.user.id, occ, access);
    if (gate) return res.status(403).json({ error: gate });
    if (occ.status !== "done") return res.status(409).json({ error: "This one isn't checked off yet" });

    let byUserId = req.body?.completed_by_user_id || null;
    let byName = (req.body?.completed_by_name || "").trim().slice(0, 80) || null;
    if (byUserId && byName) byName = null;
    if (!byUserId && !byName) byUserId = req.user.id;
    if (byUserId) {
      const memberAccess = await hasAccess(db, occ.care_recipient_id, byUserId);
      if (!memberAccess || !(await onPickerFor(db, occ, byUserId))) return res.status(400).json({ error: "That person isn't on the care team" });
    }
    await db.prepare(`
      UPDATE care_task_occurrences SET completed_by_user_id = ?, completed_by_name = ?, recorded_by = ?
      WHERE id = ? AND status = 'done'
    `).run(byUserId, byName, req.user.id, occ.id);
    if (byName) {
      await db.prepare(`
        INSERT INTO care_task_helpers (id, care_recipient_id, name)
        VALUES (?, ?, ?)
        ON CONFLICT (care_recipient_id, name) DO UPDATE SET last_used_at = NOW()
      `).run(uuid(), occ.care_recipient_id, byName);
    }
    const updated = await db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occ.id);
    return res.json({ occurrence: updated });
  } catch (err) {
    captureException(err);
    console.error("Care task done-by error:", err.message);
    return res.status(500).json({ error: "Failed to change who did it" });
  }
});

router.post("/occurrences/:id/undo", blockWhileImpersonating("undo a care task"), async (req, res) => {
  try {
    const db = await getDb();
    const occ = await db.prepare(`
      SELECT o.*, t.care_recipient_id FROM care_task_occurrences o
      JOIN care_tasks t ON o.task_id = t.id WHERE o.id = ?
    `).get(req.params.id);
    if (!occ) return res.status(404).json({ error: "Occurrence not found" });
    const access = await hasAccess(db, occ.care_recipient_id, req.user.id);
    if (!canCheckOff(access)) return res.status(403).json({ error: "Access denied" });
    const gate = await visitDayGate(db, req.user.id, occ, access);
    if (gate) return res.status(403).json({ error: gate });
    if (occ.status !== "done" && occ.status !== "skipped") {
      return res.status(409).json({ error: "Nothing to undo" });
    }
    await db.prepare(`
      UPDATE care_task_occurrences
      SET status = 'pending', completed_at = NULL, recorded_by = NULL,
          completed_by_user_id = NULL, completed_by_name = NULL, note = NULL
      WHERE id = ?
    `).run(occ.id);
    const updated = await db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occ.id);
    return res.json({ occurrence: updated });
  } catch (err) {
    captureException(err);
    console.error("Care task undo error:", err.message);
    return res.status(500).json({ error: "Failed to undo" });
  }
});

// ─── Poller tick (called from server.js under guardedPoller lock 107) ───
// 1. Materialize today's occurrences for every active task.
// 2. Due-time push to the assignee (whole team if unassigned).
// 3. Grace-window escalation push to the whole team.
// 4. Roll yesterday's still-pending occurrences to 'missed'.
async function pollCareTasks(sendPushToUser) {
  const db = await getDb();
  const tasks = await db.prepare(`
    SELECT t.*, cr.timezone AS recipient_tz, cr.first_name AS recipient_first_name,
           cr.family_user_id, u.is_demo AS owner_is_demo
    FROM care_tasks t
    JOIN care_recipients cr ON t.care_recipient_id = cr.id
    LEFT JOIN users u ON cr.family_user_id = u.id
    WHERE t.is_active = 1 AND t.archived_at IS NULL
  `).all();

  const now = new Date();

  // ─── v1.106.10 — two of the three per-task queries are now per-TICK ───
  //
  // This ran at least three queries for every active task, every minute: materialize, roll
  // yesterday's to missed, fetch today's. The middle two do not depend on each other's results
  // and were only per-task because the loop was.
  //
  // "Today" differs per task because it is computed in the care recipient's timezone — but
  // there are at most a handful of distinct dates across the whole platform at any instant,
  // so grouping by date collapses N updates into one or two. The occurrence fetch becomes one
  // query keyed by (task, date). Materialization stays in the loop: it writes per task and
  // untangling it is a bigger change than this is worth.
  const todayByTask = new Map();
  for (const t of tasks) todayByTask.set(t.id, getTodayStringInZone(taskTz(t, t.recipient_tz)));

  const byDate = new Map();
  for (const [taskId, day] of todayByTask) {
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day).push(taskId);
  }
  for (const [day, ids] of byDate) {
    if (!ids.length) continue;
    const ph = ids.map(() => "?").join(",");
    await db.prepare(
      `UPDATE care_task_occurrences SET status = 'missed'
        WHERE task_id IN (${ph}) AND status = 'pending' AND due_date < ?`
    ).run(...ids, day);
  }

  const occByTask = new Map();
  if (tasks.length) {
    const ph = tasks.map(() => "?").join(",");
    const rows = await db.prepare(
      `SELECT * FROM care_task_occurrences
        WHERE task_id IN (${ph}) AND status = 'pending'`
    ).all(...tasks.map((t) => t.id));
    for (const r of rows) {
      // Only today's, in that task's own timezone — the same filter the per-task query had.
      if (String(r.due_date).slice(0, 10) === todayByTask.get(r.task_id)) occByTask.set(r.task_id, r);
    }
  }

  for (const t of tasks) {
    const today = todayByTask.get(t.id);
    try {
      await materializeOccurrence(db, t, t.recipient_tz, today);

      // Materialization may have just created today's occurrence, which the batched read
      // above could not have seen. Fall back to a single lookup only in that case.
      let occ = occByTask.get(t.id);
      if (!occ) {
        occ = await db.prepare(
          "SELECT * FROM care_task_occurrences WHERE task_id = ? AND due_date = ? AND status = 'pending'"
        ).get(t.id, today);
      }
      if (!occ) continue;
      const dueAt = new Date(occ.due_at);
      if (now < dueAt) continue;

      // Demo hygiene: sendPushToUser already skips is_demo users, but skip
      // the whole task when the recipient's owner is demo — belt & braces.
      if (t.owner_is_demo) continue;

      const team = await teamUserIds(db, t.care_recipient_id);
      // Family-only notices (v1.99.2). If the assignee is a caregiver-only
      // user, the due push falls back to the notifiable family members so
      // the reminder never goes nowhere.
      //
      // v1.105.81 — and now also gated on READ_TASKS. Someone on the team who was not granted
      // sight of the care tasks is not told a medication is due. Note this filters the PUSH
      // only: teamUserIds still returns everyone, because the same list feeds the who-did-it
      // picker and a helper must stay selectable as the person who gave the medication even
      // though she is never notified about it.
      const { usersWithCapability } = require("../utils/access");
      const { CAP } = require("../utils/capabilities");
      const canSee = new Set(await usersWithCapability(db, t.care_recipient_id, CAP.READ_TASKS));
      const notifiable = team.filter((u) => isFamilyNotifiable(u) && canSee.has(u.id));
      const sent = occ.reminders_sent || "";
      const detail = (() => {
        try { const d = JSON.parse(t.details || "null"); return d?.med_name ? ` (${d.med_name}${d.dose ? `, ${d.dose}` : ""})` : ""; } catch { return ""; }
      })();
      const pushData = {
        type: "care_task_due",
        page: "dashboard",
        occurrenceId: occ.id,
        taskId: t.id,
        careRecipientId: t.care_recipient_id,
      };

      // Due-time reminder → assignee (or everyone if unassigned). Don't
      // fire for ancient rows (e.g. server was down): 6h cutoff, the row
      // still shows as pending in the app either way.
      const staleMs = 6 * 60 * 60000;
      if (!sent.includes("due") && now - dueAt < staleMs) {
        // v1.105.191 — tonight's person, if the task was handed to someone, else the default.
        const assigneeId = occ.assigned_user_id || t.assigned_user_id;
        let assignee = assigneeId ? notifiable.find((m) => m.id === assigneeId) : null;
        // v1.107.5 — tonight's person may be the caregiver on today's visit. Family-only was
        // "until the caregiver-side surface ships"; it has, and she was chosen by name.
        if (!assignee && assigneeId) {
          const onVisit = await visitCaregiversOn(db, t.care_recipient_id, today);
          assignee = onVisit.find((m) => m.id === assigneeId) || null;
        }
        const targets = assignee ? [assignee.id] : notifiable.map((m) => m.id);
        for (const uid of targets) {
          // v1.105.39 — `t.title` is user-authored and routinely names a condition or a
          // medication ("Evening anxiety medication"), and `detail` was literally
          // ` (med_name, dose)`. Both were rendering on locked screens. The task is still
          // one tap away; the lock screen just stops naming the drug.
          sendPushToUser(uid, {
            title: "Care task due",
            body: `Something's due now for ${t.recipient_first_name}. Tap to check it off.`,
            data: pushData,
          }, "care_task").catch(() => {});
        }
        await db.prepare("UPDATE care_task_occurrences SET reminders_sent = ? WHERE id = ?")
          .run(sent ? `${sent},due` : "due", occ.id);
        continue; // escalation waits for the next tick at the earliest
      }

      // Escalation → whole team once the grace window has passed.
      const graceMs = (t.grace_minutes ?? 45) * 60000;
      if (!sent.includes("escalated") && now - dueAt >= graceMs && now - dueAt < staleMs + graceMs) {
        for (const m of notifiable) {
          // v1.105.39 — same: the title named the medication.
          sendPushToUser(m.id, {
            title: "Care task not checked off",
            // v1.112.2 — "Betty's 5:00 PM task", not "Betty's 2026-10-12 task".
            body: `${t.recipient_first_name}'s ${dueTimeLabel(occ.due_at, taskTz(t, t.recipient_tz)) || "scheduled"} task hasn't been checked off yet. Can anyone confirm it happened?`,
            data: pushData,
          }, "care_task").catch(() => {});
        }
        await db.prepare("UPDATE care_task_occurrences SET reminders_sent = ? WHERE id = ?")
          .run(sent ? `${sent},escalated` : "escalated", occ.id);
      }
    } catch (taskErr) {
      // One bad task must never stall the rest of the loop.
      console.error(`  Care task poller error (task ${t.id}):`, taskErr.message);
    }
  }
}

module.exports = router;
module.exports.pollCareTasks = pollCareTasks;
// Shared access/team helpers — reused by careEvents.js (v1.100.0) so the
// access model stays defined in exactly one place.
// v1.109.9 — canCheckOff/canSeeTasks too, for one-time to-dos (routes/careTodos.js): same
// audience as care tasks, so the same two guards.
module.exports._shared = { visitCaregiversOn, hasAccess, canManage, canScheduleEvents, canCheckOff, canSeeTasks, accessibleRecipients, teamUserIds, isFamilyNotifiable };
