const express = require("express");
const { v4: uuid } = require("uuid");
const { getDb } = require("../models/database");
const { authenticate, requireRole } = require("../middleware/auth");
const { coarsenCoordinate } = require("../utils/geocode");
const { recipientForLinkedUser } = require("../utils/linkedAccount"); // stale-link sweep
const { getTodayStringInZone } = require("../utils/timezone");
const BookingRank = require("../../public/js/bookingRank"); // v1.151.0 — overlap + 30-day window

const router = express.Router();
router.use(authenticate);

// GET /api/assignments — list caregiver assignments for a care recipient
router.get("/", async (req, res) => {
  const db = await getDb();
  const { careRecipientId } = req.query;

  let query, params;
  const activeRole = req.user.activeRole || req.user.role;
  if (activeRole === "family") {
    query = `
      SELECT ca.*, cp.user_id AS caregiver_user_id,
        u.first_name, u.last_name, cp.rating_avg, cp.hourly_rate,
        cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
        cp.specialties, cp.certifications, cp.open_to_interview,
        cp.is_background_checked, cp.stripe_onboard_complete,
        cr.first_name AS recipient_first_name, cr.last_name AS recipient_last_name,
        /* v1.105.186 — the family brought this caregiver in; the row says so honestly */
        (SELECT COUNT(*) FROM bg_admin_vouches v
          WHERE v.caregiver_user_id = cp.user_id AND v.family_user_id = ca.family_user_id
            AND v.note = 'family-brought' AND v.revoked_at IS NULL) AS family_brought
      FROM caregiver_assignments ca
      JOIN caregiver_profiles cp ON ca.caregiver_profile_id = cp.id
      JOIN users u ON cp.user_id = u.id
      JOIN care_recipients cr ON ca.care_recipient_id = cr.id
      WHERE ca.family_user_id = ? AND ca.is_active = 1
    `;
    params = [req.user.id];
    if (careRecipientId) {
      query += " AND ca.care_recipient_id = ?";
      params.push(careRecipientId);
    }
  } else if (activeRole === "care_for") {
    // care_for users see assignments for their own linked care_recipient
    const recipient = await recipientForLinkedUser(db, req.user.id);
    if (!recipient) return res.json({ assignments: [] });
    query = `
      SELECT ca.*, cp.user_id AS caregiver_user_id,
        u.first_name, u.last_name, cp.rating_avg, cp.hourly_rate,
        cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
        cp.specialties, cp.certifications, cp.open_to_interview,
        cr.first_name AS recipient_first_name, cr.last_name AS recipient_last_name
      FROM caregiver_assignments ca
      JOIN caregiver_profiles cp ON ca.caregiver_profile_id = cp.id
      JOIN users u ON cp.user_id = u.id
      JOIN care_recipients cr ON ca.care_recipient_id = cr.id
      WHERE ca.care_recipient_id = ? AND ca.is_active = 1
    `;
    params = [recipient.id];
  } else if (activeRole === "caregiver") {
    const profile = await db.prepare("SELECT id FROM caregiver_profiles WHERE user_id = ?").get(req.user.id);
    if (!profile) return res.status(404).json({ error: "Caregiver profile not found" });
    query = `
      SELECT ca.*, cr.first_name AS recipient_first_name, cr.last_name AS recipient_last_name,
        cr.location_address, cr.location_city, cr.location_state, cr.latitude, cr.longitude,
        fu.first_name AS family_first_name, fu.last_name AS family_last_name
      FROM caregiver_assignments ca
      JOIN care_recipients cr ON ca.care_recipient_id = cr.id
      JOIN users fu ON ca.family_user_id = fu.id
      WHERE ca.caregiver_profile_id = ? AND ca.is_active = 1
    `;
    params = [profile.id];
  } else {
    return res.json({ assignments: [] });
  }

  const assignments = await db.prepare(query).all(...params);
  res.json({
    assignments: assignments.map(a => ({
      ...a,
      specialties: a.specialties ? JSON.parse(a.specialties) : undefined,
      certifications: a.certifications ? JSON.parse(a.certifications) : undefined,
    }))
  });
});

// POST /api/assignments — assign a caregiver to a care recipient
router.post("/", requireRole("family"), async (req, res) => {
  const db = await getDb();
  const { careRecipientId, caregiverProfileId, isFavorite = false } = req.body;

  if (!careRecipientId || !caregiverProfileId) {
    return res.status(400).json({ error: "careRecipientId and caregiverProfileId required" });
  }

  // Check not already assigned
  const existing = await db.prepare(`
    SELECT id FROM caregiver_assignments
    WHERE care_recipient_id = ? AND caregiver_profile_id = ? AND family_user_id = ? AND is_active = 1
  `).get(careRecipientId, caregiverProfileId, req.user.id);

  if (existing) return res.status(409).json({ error: "Caregiver already assigned" });

  const id = uuid();
  await db.prepare(`
    INSERT INTO caregiver_assignments (id, care_recipient_id, family_user_id, caregiver_profile_id, is_favorite)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, careRecipientId, req.user.id, caregiverProfileId, isFavorite ? 1 : 0);

  res.status(201).json({ assignment: { id, careRecipientId, caregiverProfileId, isFavorite } });
});

// DELETE /api/assignments/:id — unassign a caregiver
router.delete("/:id", requireRole("family"), async (req, res) => {
  const db = await getDb();
  await db.prepare("UPDATE caregiver_assignments SET is_active = 0 WHERE id = ? AND family_user_id = ?")
    .run(req.params.id, req.user.id);
  res.json({ success: true });
});

// PUT /api/assignments/:id/favorite — toggle favorite status
router.put("/:id/favorite", requireRole("family"), async (req, res) => {
  const db = await getDb();
  // Toggle: flip current value
  const current = await db.prepare("SELECT is_favorite FROM caregiver_assignments WHERE id = ? AND family_user_id = ?")
    .get(req.params.id, req.user.id);
  const newVal = current && current.is_favorite ? 0 : 1;
  await db.prepare("UPDATE caregiver_assignments SET is_favorite = ? WHERE id = ? AND family_user_id = ?")
    .run(newVal, req.params.id, req.user.id);
  res.json({ success: true, isFavorite: !!newVal });
});

// ─── GET /api/assignments/suggestions?careRecipientId=X ───
// Smart caregiver suggestions for the Request Care modal.
// Combines: (1) past caregivers for this recipient (session history),
//           (2) assigned caregivers, (3) nearby available caregivers.
// Returns a unified list with source labels and relevance signals.
router.get("/suggestions", async (req, res) => {
  try {
    const db = await getDb();
    const { careRecipientId } = req.query;
    const userId = req.user.id;
    // v1.151.0 — the visit being booked, so a caregiver already busy then is marked, never
    // offered as the best match. Naive care-location values, the same shape sessions store.
    const want = {
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : null,
      time: /^\d{1,2}:\d{2}$/.test(String(req.query.time || '')) ? String(req.query.time) : null,
      durationHours: Math.min(24, Math.max(0, parseFloat(req.query.durationHours) || 0)),
    };
    const excludeSessionId = typeof req.query.excludeSessionId === 'string' ? req.query.excludeSessionId : null;
    const activeRole = req.user.activeRole || req.user.role;

    // Resolve care recipient: explicit param, or auto from role
    let recipientId = careRecipientId;
    if (!recipientId && activeRole === 'care_for') {
      const r = await recipientForLinkedUser(db, userId);
      if (r) recipientId = r.id;
    }

    // Demo isolation
    const me = await db.prepare("SELECT is_demo FROM users WHERE id = ?").get(userId);
    const isDemo = me && me.is_demo ? 1 : 0;

    // v1.151.0 — "recent" is a COMPLETED visit in the last 30 days, counted in the care
    // location's calendar. A visit booked for next month is not currency ("nudge to currency").
    let recentCutoff = null;
    if (recipientId) {
      const tzRow = await db.prepare("SELECT timezone FROM care_recipients WHERE id = ?").get(recipientId);
      recentCutoff = BookingRank.minusDays(getTodayStringInZone(tzRow?.timezone || undefined), 30);
    }

    // 1) Caregivers from session history + assignments for this recipient
    //    This catches both formally assigned AND anyone who has cared for this person before
    const knownCaregivers = recipientId ? await db.prepare(`
      SELECT cp.id AS caregiver_profile_id, cp.user_id AS caregiver_user_id,
        u.first_name, u.last_name,
        cp.hourly_rate, cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
        cp.specialties, cp.certifications, cp.open_to_interview,
        cp.rating_avg, cp.rating_count, cp.is_available, cp.is_background_checked,
        cp.location_city, cp.location_state,
        COUNT(DISTINCT cs.id) AS visit_count,
        MAX(cs.scheduled_date) AS last_visit,
        COUNT(DISTINCT CASE WHEN cs.status = 'completed' AND cs.scheduled_date >= ? THEN cs.id END) AS recent_visits,
        MAX(CASE WHEN cs.status = 'completed' THEN cs.scheduled_date END) AS last_completed_visit,
        COALESCE(MAX(CASE WHEN ca.is_active = 1 THEN 1 ELSE 0 END), 0) AS is_assigned,
        COALESCE(MAX(CASE WHEN ca.is_favorite = 1 THEN 1 ELSE 0 END), 0) AS is_favorite,
        COALESCE(AVG(CASE WHEN r.rating IS NOT NULL THEN r.rating END), 0) AS avg_family_rating
      FROM caregiver_profiles cp
      JOIN users u ON cp.user_id = u.id
      LEFT JOIN care_sessions cs ON cs.caregiver_id = cp.id
        AND cs.care_recipient_id = ? AND cs.status IN ('completed', 'in_progress', 'confirmed')
      LEFT JOIN caregiver_assignments ca ON ca.caregiver_profile_id = cp.id
        AND ca.care_recipient_id = ? AND ca.family_user_id = ?
      LEFT JOIN reviews r ON r.caregiver_id = cp.id AND r.family_user_id = ?
      -- v1.105.83 — a caregiver you have VOUCHED for belongs in your list, even though she has
      -- never worked a session for you.
      --
      -- Julia is the case. She is fully onboarded, ID approved, and Pete vouched for her — a
      -- vouch being, per the schema, "an admin's approval of ONE caregiver working for ONE
      -- family". The system therefore already considers her authorised to work for Betty. But
      -- the booking picker only ever offered (a) people with a prior SESSION for this recipient
      -- and (b) people with coordinates within range, and she has neither: no session because
      -- she has never been booked, and no coordinates because onboarding does not require an
      -- address.
      --
      -- That is a cold start with no exit. You need a booking to appear in the known list and
      -- an address to appear in the nearby list, so a caregiver without an address can never
      -- receive a first booking from anyone. Pete: "she's ready to go and I can't hire her
      -- because I can't find her."
      WHERE (
          cs.id IS NOT NULL
          OR (ca.id IS NOT NULL AND ca.is_active = 1)
          OR EXISTS (
            SELECT 1 FROM bg_admin_vouches v
            WHERE v.caregiver_user_id = cp.user_id AND v.family_user_id = ? AND v.revoked_at IS NULL
          )
        )
        AND COALESCE(u.is_active, 1) = 1
        AND COALESCE(u.is_demo, 0) = ?
        AND COALESCE(cp.account_paused, 0) = 0
        -- v1.151.0 — never yourself: a family member who also holds a caregiver profile was
        -- listed in their own booking picker as "Available".
        AND cp.user_id <> ?
      GROUP BY cp.id, cp.user_id, u.first_name, u.last_name,
        cp.hourly_rate, cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
        cp.specialties, cp.certifications, cp.open_to_interview,
        cp.rating_avg, cp.rating_count, cp.is_available, cp.is_background_checked,
        cp.location_city, cp.location_state
      ORDER BY
        COALESCE(MAX(CASE WHEN ca.is_favorite = 1 THEN 1 ELSE 0 END), 0) DESC,
        COUNT(DISTINCT cs.id) DESC,
        MAX(cs.scheduled_date) DESC
    `).all(recentCutoff || '9999-12-31', recipientId, recipientId, userId, userId, userId, isDemo, userId) : [];

    const knownIds = new Set(knownCaregivers.map(c => c.caregiver_profile_id));

    // 2) Nearby available caregivers not already in the known list
    //    Use care recipient's location as center
    let nearbyCaregivers = [];
    if (recipientId) {
      const recipient = await db.prepare(
        "SELECT latitude, longitude FROM care_recipients WHERE id = ?"
      ).get(recipientId);

      if (recipient?.latitude && recipient?.longitude) {
        const lat = parseFloat(recipient.latitude);
        const lng = parseFloat(recipient.longitude);
        // Simple distance approximation (good enough for <50mi)
        const nearby = await db.prepare(`
          SELECT cp.id AS caregiver_profile_id, cp.user_id AS caregiver_user_id,
            u.first_name, u.last_name,
            cp.hourly_rate, cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
            cp.specialties, cp.certifications, cp.open_to_interview,
            cp.rating_avg, cp.rating_count, cp.is_available, cp.is_background_checked,
            cp.location_city, cp.location_state, cp.latitude, cp.longitude
          FROM caregiver_profiles cp
          JOIN users u ON cp.user_id = u.id
          WHERE cp.is_available = 1
            AND COALESCE(u.is_active, 1) = 1
            AND COALESCE(u.is_demo, 0) = ?
            AND COALESCE(cp.account_paused, 0) = 0
            AND cp.onboarding_complete = 1
            AND cp.latitude IS NOT NULL AND cp.longitude IS NOT NULL
            AND cp.user_id <> ?
          ORDER BY cp.rating_avg DESC
          LIMIT 20
        `).all(isDemo, userId);

        // Filter by distance in JS (haversine)
        const toRad = (d) => d * Math.PI / 180;
        const haversine = (lat1, lon1, lat2, lon2) => {
          const R = 3959; // miles
          const dLat = toRad(lat2 - lat1);
          const dLon = toRad(lon2 - lon1);
          const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
          return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        };

        for (const c of nearby) {
          if (knownIds.has(c.caregiver_profile_id)) continue;
          const dist = haversine(lat, lng, parseFloat(c.latitude), parseFloat(c.longitude));
          if (dist <= 25) {
            nearbyCaregivers.push({
              ...c,
              // v1.105.121 — the distance is measured from the exact point, then the point is
              // rounded to ~1 mile before it leaves. A caregiver's precise coordinates are her
              // home address, and this list handed them to any family who opened the booking
              // picker.
              latitude: coarsenCoordinate(c.latitude),
              longitude: coarsenCoordinate(c.longitude),
              distance: Math.round(dist * 10) / 10,
              visit_count: 0, last_visit: null, is_assigned: 0, is_favorite: 0,
              specialties: c.specialties ? JSON.parse(c.specialties) : [],
              certifications: c.certifications ? JSON.parse(c.certifications) : [],
            });
          }
        }
        nearbyCaregivers.sort((a, b) => a.distance - b.distance);
        nearbyCaregivers = nearbyCaregivers.slice(0, 10);
      }
    }

    // Format known caregivers
    const formatKnown = knownCaregivers.map(c => ({
      ...c,
      specialties: c.specialties ? JSON.parse(c.specialties) : [],
      certifications: c.certifications ? JSON.parse(c.certifications) : [],
      source: c.visit_count > 0 ? 'history' : 'assigned',
      distance: null,
    }));

    const suggestions = [
      ...formatKnown.map(c => ({ ...c, source: c.visit_count > 0 ? 'history' : 'assigned' })),
      ...nearbyCaregivers.map(c => ({ ...c, source: 'nearby', recent_visits: 0, last_completed_visit: null })),
    ];

    // v1.151.0 — already booked then? Confirmed or in-progress visits on that day, or the day
    // before (an overnight runs into the morning), for anyone in the list, for ANY family.
    // Only the fact of the clash leaves the server — the time too only when the clash is with
    // this same person's own visit.
    if (want.date && want.time && want.durationHours > 0 && suggestions.length) {
      const ids = suggestions.map(c => c.caregiver_profile_id);
      const prev = BookingRank.minusDays(want.date, 1);
      const rows = await db.prepare(`
        SELECT cs.id, cs.caregiver_id, cs.care_recipient_id, cs.scheduled_date, cs.scheduled_time, cs.duration_hours
        FROM care_sessions cs
        WHERE cs.caregiver_id IN (${ids.map(() => '?').join(',')})
          AND cs.status IN ('confirmed', 'in_progress')
          AND cs.scheduled_date IN (?, ?)
      `).all(...ids, want.date, prev);
      const busy = new Map();
      for (const r of rows) {
        if (excludeSessionId && r.id === excludeSessionId) continue;
        const theirs = { date: r.scheduled_date, time: r.scheduled_time, durationHours: r.duration_hours };
        if (!BookingRank.overlaps(theirs, want)) continue;
        const sameRecipient = !!recipientId && r.care_recipient_id === recipientId;
        const had = busy.get(r.caregiver_id);
        if (!had || (sameRecipient && !had.sameRecipient)) {
          busy.set(r.caregiver_id, sameRecipient
            ? { sameRecipient: true, date: r.scheduled_date, time: r.scheduled_time, durationHours: Number(r.duration_hours) }
            : { sameRecipient: false });
        }
      }
      for (const c of suggestions) c.booked = busy.get(c.caregiver_profile_id) || null;
    }

    res.json({ suggestions });
  } catch (err) {
    console.error("Caregiver suggestions error:", err);
    res.status(500).json({ error: "Failed to get suggestions" });
  }
});

module.exports = router;
