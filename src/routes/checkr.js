const express = require("express");
const { SEVERITY } = require("../utils/auditSeverity");
const { activeVouchesFor } = require("../utils/vouches");
const { getDb } = require("../models/database");
const { authenticate, requireRole } = require("../middleware/auth");
const { writeAuditLog } = require("../middleware/auditLog");
const { captureException } = require("../utils/sentry");
const { phaseFor, PHASE } = require("../constants/checkrStatus");
const { blockPendingAdminReview } = require("../utils/caregiverBlock");
const { recordCheckrEvent, evidenceFor, evidenceForMany, notifyAdmins } = require("../utils/checkrEvidence");
// v1.174.2 — Pete, 12/4: a "background check … Tina Houston" push "just opens the app. take me to
// admin/bg checks." The webhook pushes went out with no data at all, so the router had nothing
// to route on. Every admin-facing Checkr push now carries this.
const ADMIN_BG_PUSH = { type: "checkr_update", page: "admin", adminTab: "bgchecks" };
const { requestIfReady: requestBgCheckIfReady, readiness: bgReadiness } = require("../utils/bgCheckRequest"); // v1.132.0

const router = express.Router();

// ─── Helper: check if background checks are enabled by admin ───
async function bgChecksEnabled() {
  const db = await getDb();
  const row = await db.prepare("SELECT value FROM platform_settings WHERE key = 'bg_checks_enabled'").get();
  return row?.value === 'true';
}

// ─── GET /api/checkr/bg-checks-enabled ───
router.get("/bg-checks-enabled", async (req, res) => {
  try {
    const enabled = await bgChecksEnabled();
    res.json({ bgChecksEnabled: enabled });
  } catch (err) {
    res.status(500).json({ error: "Failed to check background check status" });
  }
});

// ─── PUT /api/checkr/bg-checks-enabled ───
// Toggle background checks on/off — admin kill switch
router.put("/bg-checks-enabled", authenticate, async (req, res) => {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: "enabled must be true or false" });
  }
  try {
    const db = await getDb();
    const adminCheck = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(req.user.id);
    if (!adminCheck?.is_admin) return res.status(403).json({ error: "Admin only" });
    await db.prepare(
      "INSERT INTO platform_settings (key, value) VALUES ('bg_checks_enabled', ?) ON CONFLICT (key) DO UPDATE SET value = ?, updated_at = NOW()"
    ).run(String(enabled), String(enabled));
    console.log(`🔍 Background checks ${enabled ? 'ENABLED' : 'DISABLED'} by admin`);
    res.json({ bgChecksEnabled: enabled });
  } catch (err) {
    res.status(500).json({ error: "Failed to update background check status" });
  }
});

// ─── Checkr API helpers ───
// Use staging URL when CHECKR_STAGING=true (set in Railway env for testing)
const CHECKR_API_BASE = process.env.CHECKR_STAGING === "true"
  ? "https://api.checkr-staging.com/v1"
  : "https://api.checkr.com/v1";

function getCheckrKey() {
  const key = (process.env.CHECKR_API_KEY || "").trim();
  if (!key) throw new Error("CHECKR_API_KEY not configured");
  return key;
}

async function checkrRequest(method, path, body = null) {
  const key = getCheckrKey();
  const opts = {
    method,
    // v1.105.51 — every Checkr call was untimed, inside a request handler: a slow vendor
    // held the socket and a worker slot indefinitely and the caregiver saw a spinner.
    signal: AbortSignal.timeout(8000),
    headers: {
      "Authorization": "Basic " + Buffer.from(key + ":").toString("base64"),
      "Content-Type": "application/json",
    },
  };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(`${CHECKR_API_BASE}${path}`, opts);
  const data = await res.json();
  if (!res.ok) {
    console.error(`[checkr] ${method} ${path} failed:`, data);
    throw new Error(data.error || data.message || `Checkr API error ${res.status}`);
  }
  return data;
}

// ─── POST /api/checkr/session-token ───
// Generates a Checkr Embed session token for the WebSDK
// The frontend calls this via sessionTokenPath prop on the NewInvitation embed
router.post("/session-token", authenticate, requireRole("caregiver"), async (req, res) => {
  // Kill switch check
  if (!(await bgChecksEnabled())) {
    return res.status(503).json({ error: "Background checks are currently disabled by the administrator." });
  }
  try {
    getCheckrKey();
  } catch {
    return res.status(503).json({ error: "Background check service is not configured" });
  }

  try {
    const db = await getDb();
    const profile = await db.prepare("SELECT * FROM caregiver_profiles WHERE user_id = ?").get(req.user.id);
    if (!profile) return res.status(404).json({ error: "Caregiver profile not found" });

    // Use the configured package or default
    const { slug: packageSlug } = await resolvePackage();

    // Request a session token from Checkr — this is what the Embed uses
    const tokenData = await checkrRequest("POST", "/embed_sessions", {
      package: packageSlug,
    });

    console.log(`[checkr] Session token created for embed, user: ${req.user.id}`);

    // Return the token — the WebSDK uses this to render the invitation form
    res.json({
      sessionToken: tokenData.token || tokenData.session_token,
      expiresAt: tokenData.expires_at,
    });
  } catch (err) {
    console.error("[checkr] Session token error:", err);
    res.status(500).json({ error: "Failed to create background check session" });
  }
});

// ─── GET /api/checkr/config ───
// Returns frontend configuration for Checkr Embeds (no secrets exposed)
router.get("/config", authenticate, async (req, res) => {
  const isStaging = process.env.CHECKR_STAGING === "true";
  res.json({
    configured: !!process.env.CHECKR_API_KEY,
    staging: isStaging,
    embedUrl: isStaging
      ? "https://embed.checkr-staging.com"
      : "https://embed.checkr.com",
  });
});

// ─── resolvePackage — which Checkr package InPlace orders (v1.131.0) ───
//
// One answer for every route. CHECKR_PACKAGE wins if it names a package on the account; otherwise
// the package called "inPlace Starter" (Pete's — SSN trace, national criminal, sex offender, global
// watchlist, MVR; $39.49 on the dashboard 11/18). If neither exists we REFUSE rather than order
// whatever Checkr lists first: a wrong package is a wrong bill and a wrong screening.
const STARTER_NAME = /^in\s*place\s*starter$/i;
async function resolvePackage() {
  const wanted = (process.env.CHECKR_PACKAGE || "").trim();
  let nodeId = null;
  let packages = [];
  try {
    const nodesResp = await checkrRequest("GET", "/nodes?include=packages");
    const nodes = nodesResp?.data || [];
    if (nodes.length > 0) {
      nodeId = nodes[0].id; // InPlace has one business line
      packages = nodes[0].packages || [];
    }
  } catch (e) {
    // Account hierarchy is not enabled on every account — fall through to GET /packages.
  }
  if (!packages.length) {
    try {
      const pkgsResp = await checkrRequest("GET", "/packages");
      packages = pkgsResp?.data || [];
    } catch (e) {
      console.warn("[checkr] GET /packages failed:", e.message);
    }
  }
  if (!packages.length) {
    // Could not list them; order by name and let Checkr refuse a bad one, rather than guess.
    return { slug: wanted || "inplace_starter", nodeId };
  }
  const bySlug = (s) => packages.find((p) => p.slug === s);
  const pick = (wanted && bySlug(wanted))
    || packages.find((p) => STARTER_NAME.test(String(p.name || "").trim()))
    || bySlug("inplace_starter");
  if (!pick) {
    throw new Error(`No "inPlace Starter" package on the Checkr account (found: ${packages.map((p) => p.slug).join(", ")}). Refusing to order a different one.`);
  }
  return { slug: pick.slug, nodeId };
}

// ─── sendInvitation — the one way a Checkr invitation is created (v1.131.0) ───
//
// Used by the caregiver's own "Email me the Checkr form" button AND by the admin's "Send Checkr
// form" button (Pete, 11/18: "do something that allows me to send them an email on file to
// complete their background check. Because I have to be able to test it before I tell paying
// customers 'it works!'"). One function so the two can never drift.
//
// Billing: the invitation is created with InPlace's own API key against InPlace's package, so
// Checkr invoices InPlace's account — the caregiver is never asked to pay Checkr anything.
//
// Returns { code, body } instead of writing to res, so both routes can answer with it.
async function sendInvitation(db, userId, opts = {}) {
  const reply = (code, body) => ({ code, body });
  try {
      const profile = await db.prepare(
        "SELECT * FROM caregiver_profiles WHERE user_id = ?"
      ).get(userId);

      if (!profile) return reply(404, { error: "Caregiver profile not found" });

      // Verify payment was made (staging can bypass).
      // An admin sending the form is InPlace choosing to cover it: Checkr bills InPlace's account
      // either way, and the $30 caregiver fee is InPlace's own policy, which an admin may waive.
      // Consent: Checkr's own form collects the FCRA disclosure and authorization from her before
      // anything is run, so an admin-sent invitation does not need the InPlace checkbox first.
      const isStaging = process.env.CHECKR_STAGING === "true";
      const byAdmin = opts.actor === "admin";
      if (byAdmin && !profile.background_check_paid) {
        await db.prepare("UPDATE caregiver_profiles SET background_check_paid = 1, updated_at = NOW() WHERE user_id = ?").run(userId);
        profile.background_check_paid = 1;
      }
      if (byAdmin && !profile.background_check_consent) profile.background_check_consent = 1;
      // v1.132.0 — Pete: "I don't want them to pay the $30 upfront." The gate a caregiver meets
      // is now an admin's APPROVAL, not a payment. An approved request counts as paid by InPlace.
      if (!byAdmin && profile.bg_check_approved_at && !profile.background_check_paid) {
        await db.prepare("UPDATE caregiver_profiles SET background_check_paid = 1, updated_at = NOW() WHERE user_id = ?").run(userId);
        profile.background_check_paid = 1;
      }
      if (!byAdmin && !profile.bg_check_approved_at && !isStaging) {
        return reply(403, { error: "Your background check is waiting for InPlace to approve it.", code: "AWAITING_APPROVAL" });
      }
      if (!profile.background_check_paid && !isStaging) {
        return reply(400, { error: "Background check payment required first" });
      }
      if (!profile.background_check_paid && isStaging) {
        // In staging, auto-mark as paid so the flow continues
        await db.prepare("UPDATE caregiver_profiles SET background_check_paid = 1, updated_at = NOW() WHERE user_id = ?").run(userId);
        console.log(`[checkr] Staging: auto-marked background_check_paid for user ${userId}`);
      }

      // Verify consent (staging can bypass)
      if (!profile.background_check_consent && !isStaging) {
        return reply(400, { error: "Background check consent required" });
      }
      if (!profile.background_check_consent && isStaging) {
        await db.prepare("UPDATE caregiver_profiles SET background_check_consent = 1, background_check_consent_at = NOW(), updated_at = NOW() WHERE user_id = ?").run(userId);
        console.log(`[checkr] Staging: auto-set background_check_consent for user ${userId}`);
      }

      // ─── v1.106.14 — a failed check is not self-service ───
      //
      // This used to include 'rejected' and 'did_not_pass', so a caregiver who had failed could
      // press the button and start a fresh check with nobody told. Pete's rule is the opposite:
      // "they don't get an invitation to do anything until I am in the loop and have reviewed
      // their check." Re-initiating is now limited to checks that ended WITHOUT a result — an
      // expired or cancelled invitation, where starting again is simply finishing what was begun.
      //
      // An adverse outcome needs an admin. RESTARTABLE in constants/checkrStatus.js is the same
      // set for the same reason, and the test pins them equal so they cannot drift.
      const { RESTARTABLE } = require("../constants/checkrStatus");
      const reInitiatableStatuses = RESTARTABLE;
      if (profile.checkr_candidate_id && profile.checkr_invitation_id) {
        // An admin may also re-send a form that is out and unanswered ('invitation_sent') — that is
        // "she lost the email", not a second check. Nothing with a result is re-sendable by anyone.
        const resendable = byAdmin && profile.checkr_status === "invitation_sent";
        if (!reInitiatableStatuses.includes(profile.checkr_status) && !resendable) {
          return reply(200, {
            status: "already_initiated",
            checkrStatus: profile.checkr_status,
            message: "Background check has already been initiated."
          });
        }
        // Re-initiating: clear old invitation so a new one can be created
        console.log(`[checkr] Re-initiating BG check for user ${userId} (previous status: ${profile.checkr_status})`);
      }

      // Verify required fields
      const user = await db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      const missing = [];
      if (!profile.legal_first_name) missing.push("legal first name");
      if (!profile.legal_last_name) missing.push("legal last name");
      if (!profile.date_of_birth) missing.push("date of birth");
      if (!user.email) missing.push("email");
      if (missing.length > 0) {
        return reply(400, {
          error: `Missing required info: ${missing.join(", ")}`,
          missing
        });
      }

      // Determine email for Checkr candidate
      // In staging: use override email from request body, or strip plus-addressing from account email
      let checkrEmail = user.email;
      if (isStaging) {
        if (opts.checkrEmail) {
          checkrEmail = opts.checkrEmail;
        } else {
          // Strip plus-addressing: peter+nick@yourinplace.com → peter@yourinplace.com
          checkrEmail = user.email.replace(/\+[^@]*@/, '@');
        }
        console.log(`[checkr] Staging: using email ${checkrEmail} for Checkr (account email: ${user.email})`);
      }

      // Step 1: Create or reuse candidate in Checkr
      // Certification requires: first_name, middle_name OR no_middle_name, last_name, zip, phone, email, custom_id
      let candidate;
      if (profile.checkr_candidate_id) {
        // Re-initiation: reuse existing candidate
        console.log(`[checkr] Reusing existing candidate ${profile.checkr_candidate_id} for user ${userId}`);
        candidate = { id: profile.checkr_candidate_id };
      } else {
        console.log(`[checkr] Creating candidate for ${profile.legal_first_name} ${profile.legal_last_name}`);
        const candidatePayload = {
          first_name: profile.legal_first_name,
          last_name: profile.legal_last_name,
          no_middle_name: !profile.legal_middle_name,
          email: checkrEmail,
          phone: user.phone || undefined,
          dob: profile.date_of_birth,
          // SSN not sent here — candidate provides full SSN via Checkr's invitation flow
          zipcode: profile.zip || undefined,
          work_locations: [{ country: "US", state: profile.location_state || "VA", city: profile.location_city || "Radford" }],
          custom_id: userId,
          driver_license_number: profile.dl_number || undefined,
          driver_license_state: profile.dl_state || undefined,
        };
        if (profile.legal_middle_name) candidatePayload.middle_name = profile.legal_middle_name;
        candidate = await checkrRequest("POST", "/candidates", candidatePayload);
        console.log(`[checkr] Candidate created: ${candidate.id}`);
      }

      // Save candidate ID immediately (or reset status for re-initiation)
      await db.prepare(
        "UPDATE caregiver_profiles SET checkr_candidate_id = ?, checkr_status = 'initiated', checkr_eta = NULL, updated_at = NOW() WHERE user_id = ?"
      ).run(candidate.id, userId);

      // Step 2: Create invitation — Checkr emails the candidate a link
      // to provide full SSN, consent, and complete the background check
      console.log(`[checkr] Creating invitation for candidate ${candidate.id}`);

      // The package is pinned — see resolvePackage(). It used to take "the first package on
      // the account", and the account also holds Complete Criminal ($89.99) and international
      // packages; which one came first was up to Checkr's sort order.
      const { slug: packageSlug, nodeId } = await resolvePackage();

      const invitationPayload = {
        candidate_id: candidate.id,
        package: packageSlug,
        work_locations: [{ city: profile.location_city || "Radford", state: profile.location_state || "VA", country: "US" }],
      };
      if (nodeId) invitationPayload.node = nodeId;

      const invitation = await checkrRequest("POST", "/invitations", invitationPayload);

      console.log(`[checkr] Invitation created: ${invitation.id}, status: ${invitation.status}`);

      // Save invitation ID
      await db.prepare(
        "UPDATE caregiver_profiles SET checkr_invitation_id = ?, checkr_status = 'invitation_sent', updated_at = NOW() WHERE user_id = ?"
      ).run(invitation.id, userId);

      // Audit log
      writeAuditLog({
        userId: userId,
        userEmail: user.email,
        userRole: "caregiver",
        action: "checkr_initiated",
        endpoint: "/api/checkr/initiate",
        method: "POST",
        details: { candidateId: candidate.id, invitationId: invitation.id, package: packageSlug },
        severity: "info",
      });


    // Evidence, not vibes: Checkr's API answered with a real invitation id. That is the one fact
    // this step is allowed to claim, and it is recorded as such (utils/checkrEvidence).
    await recordCheckrEvent(db, {
      source: "api", type: "invitation.created", userId,
      candidateId: candidate.id, invitationId: invitation.id, status: invitation.status || null,
    });
    await db.prepare(
      "UPDATE caregiver_profiles SET checkr_invitation_url = ?, checkr_invitation_sent_to = ? WHERE user_id = ?"
    ).run(invitation.invitation_url || null, checkrEmail, userId);

    const who = `${user.first_name || ""} ${user.last_name || ""}`.trim() || user.email;
    await notifyAdmins(db, {
      eventType: "checkr_invitation_sent",
      title: `✉️ Checkr form sent — ${who}`,
      message: `Checkr created invitation ${invitation.id} for ${who} and is emailing it to ${checkrEmail}`
        + (opts.actor === "admin" ? " (sent by an admin)." : " (the caregiver asked for it).")
        + " InPlace's Checkr account will be billed when the report completes.",
      pushTitle: "Background check form sent",
      pushBody: "Checkr is emailing a caregiver their background check form. Open InPlace for details.",
      metadata: { userId, candidateId: candidate.id, invitationId: invitation.id, package: packageSlug, actor: opts.actor || "caregiver" },
    });

    return reply(200, {
      status: "invitation_sent",
      message: `Checkr is emailing the background check form to ${checkrEmail}.`,
      sentTo: checkrEmail,
      candidateId: candidate.id,
      invitationId: invitation.id,
      invitationUrl: invitation.invitation_url || null,
      package: packageSlug,
    });
  } catch (err) {
    console.error("[checkr] Initiation error:", err);
    captureException(err, { where: "checkr: sendInvitation", userId });
    return reply(500, { error: "Failed to send the background check form. Please try again or contact support.", detail: err.message });
  }
}

// ─── POST /api/checkr/initiate ───
// Called after background check payment succeeds.
// Creates a Checkr candidate and sends them an invitation to complete the check.
// Caregiver must have: legal name, DOB, address, and consent. SSN is collected by Checkr's invitation flow.
router.post("/initiate", authenticate, requireRole("caregiver"), async (req, res) => {
  const db = await getDb();

  // ─── v1.106.14 — a caregiver under review is told that, before anything else ───
  //
  // Ahead of the kill switch and the configured-check on purpose. Both answer 503, and
  // "the background check service is not configured yet" is not what is true for this person:
  // they are stopped pending an admin, and that stays true whatever state the integration is
  // in. Getting the order wrong here sends someone who has been blocked to support asking why
  // the service is broken.
  //
  // The pause IS the "wait for Pete" state — set by the adverse Checkr webhooks and by the
  // admin reject, both through utils/caregiverBlock.
  const paused = await db.prepare(
    "SELECT account_paused FROM caregiver_profiles WHERE user_id = ?"
  ).get(req.user.id);
  if (paused?.account_paused) {
    return res.status(403).json({
      error: "Your background check is under review. There's nothing you need to do right now — we'll be in touch.",
      code: "PENDING_ADMIN_REVIEW",
    });
  }

  // Kill switch check
  if (!(await bgChecksEnabled())) {
    return res.status(503).json({ error: "Background checks are currently disabled by the administrator." });
  }

  try {
    // Verify Checkr is configured
    getCheckrKey();
  } catch {
    return res.status(503).json({ error: "Background check service is not configured yet." });
  }

  // v1.132.0 — not approved yet: this button ASKS (Pete approves in Needs you). Tapping it is
  // agreeing to the check, the same agreement the onboarding checkbox records.
  const pre = await db.prepare("SELECT bg_check_approved_at, background_check_consent FROM caregiver_profiles WHERE user_id = ?").get(req.user.id);
  if (pre && !pre.bg_check_approved_at && process.env.CHECKR_STAGING !== "true") {
    if (!pre.background_check_consent) {
      await db.prepare("UPDATE caregiver_profiles SET background_check_consent = 1, background_check_consent_at = NOW(), updated_at = NOW() WHERE user_id = ?").run(req.user.id);
    }
    await requestBgCheckIfReady(db, req.user.id, { explicit: true }); // she tapped "I'm ready"
    const row = await db.prepare("SELECT bg_check_requested_at FROM caregiver_profiles WHERE user_id = ?").get(req.user.id);
    return res.json({ status: "requested", requestedAt: row?.bg_check_requested_at || null,
      message: "InPlace has your request. You'll get a notification when it's approved." });
  }

  const out = await sendInvitation(db, req.user.id, { checkrEmail: req.body && req.body.checkrEmail, actor: "caregiver" });
  if (out.code >= 500) delete out.body.detail; // the caregiver gets the plain sentence; Sentry has the rest
  return res.status(out.code).json(out.body);
});

// ─── GET /api/checkr/status ───
// Check current Checkr status for the logged-in caregiver
router.get("/status", authenticate, requireRole("caregiver"), async (req, res) => {
  const db = await getDb();

  try {
    const profile = await db.prepare(
      "SELECT checkr_status, checkr_candidate_id, checkr_invitation_id, checkr_report_id, is_background_checked, background_check_paid FROM caregiver_profiles WHERE user_id = ?"
    ).get(req.user.id);

    if (!profile) return res.status(404).json({ error: "Caregiver profile not found" });

    const response = {
      checkrConfigured: !!process.env.CHECKR_API_KEY,
      staging: process.env.CHECKR_STAGING === "true",
      paid: !!profile.background_check_paid,
      // v1.131.0 — never 'pending' for "nothing has happened": that word was read as "running".
      status: profile.is_background_checked ? "complete" : (profile.checkr_status || "not_started"),
      // v1.106.13 — `status` above is a Checkr implementation detail, and the two screens that
      // consumed it each enumerated a different subset of the fifteen possible values, silently
      // funnelling the rest into a default. `phase` is the derived situation the UI actually
      // needs; src/constants/checkrStatus.js owns the mapping, and an unmapped status resolves
      // to 'unknown' rather than inheriting a branch that means something else.
      phase: phaseFor(profile.checkr_status, profile.is_background_checked),
      cleared: !!profile.is_background_checked,
      vouches: (await activeVouchesFor(db, req.user.id)).map((v) => ({ familyName: v.family_name, since: v.created_at })),
      candidateId: profile.checkr_candidate_id || null,
      invitationId: profile.checkr_invitation_id || null,
      reportId: profile.checkr_report_id || null,
    };

    // If we have a candidate but status is stale, check Checkr for updates
    if (profile.checkr_candidate_id && !profile.is_background_checked && process.env.CHECKR_API_KEY) {
      try {
        const candidate = await checkrRequest("GET", `/candidates/${profile.checkr_candidate_id}`);
        if (candidate.report_ids && candidate.report_ids.length > 0) {
          const reportId = candidate.report_ids[0];
          const report = await checkrRequest("GET", `/reports/${reportId}`);

          // v1.131.0 — Checkr's API just showed us a report exists (and maybe its result). That is
          // evidence; record it the same way a webhook would be, deduped on a synthetic id.
          await recordCheckrEvent(db, {
            source: "api", type: "report.created", eventId: `api:report.created:${reportId}`,
            userId: req.user.id, candidateId: profile.checkr_candidate_id, reportId, status: report.status || null,
          });
          if (report.status === "complete" && report.result) {
            await recordCheckrEvent(db, {
              source: "api", type: "report.completed", eventId: `api:report.completed:${reportId}`,
              userId: req.user.id, candidateId: profile.checkr_candidate_id, reportId,
              status: report.status, result: report.result,
            });
          }

          // Update our records with latest status
          // Certification: use report.result (clear/consider) for findings, report.status for lifecycle (complete/pending)
          let newStatus = profile.checkr_status;
          let cleared = false;
          const actualResult = report.result || report.status;
          if (actualResult === "clear") {
            newStatus = "clear";
            cleared = true;
          } else if (actualResult === "consider") {
            newStatus = "consider"; // has flags but not disqualified
          } else if (report.status === "pending") {
            newStatus = "processing";
          }

          await db.prepare(
            "UPDATE caregiver_profiles SET checkr_status = ?, checkr_report_id = ?, is_background_checked = ? WHERE user_id = ?"
          ).run(newStatus, reportId, cleared ? 1 : 0, req.user.id);

          response.status = newStatus;
          response.cleared = cleared;
          response.reportId = reportId;
          response.phase = phaseFor(newStatus, cleared);
        }
      } catch (err) {
        console.error("[checkr] Status check error:", err.message);
        // Don't fail the request — return cached status
      }
    }

    // v1.131.0 — the dates Checkr confirmed, so the screen can say "Checkr confirmed it has your
    // form on Nov 18" instead of "processing". Where the invitation went and its link, for
    // "check your email" and "open the form".
    response.evidence = await evidenceFor(db, req.user.id);
    const inv = await db.prepare(
      "SELECT checkr_invitation_url, checkr_invitation_sent_to FROM caregiver_profiles WHERE user_id = ?"
    ).get(req.user.id);
    response.invitationUrl = inv?.checkr_invitation_url || null;
    response.sentTo = inv?.checkr_invitation_sent_to || null;
    // v1.132.0 — the request and Pete's approval, and what Checkr is (or will be) given.
    const full = await db.prepare("SELECT * FROM caregiver_profiles WHERE user_id = ?").get(req.user.id);
    const me = await db.prepare("SELECT email, phone FROM users WHERE id = ?").get(req.user.id);
    response.requestedAt = full?.bg_check_requested_at || null;
    response.approvedAt = full?.bg_check_approved_at || null;
    response.consented = !!full?.background_check_consent;
    response.details = bgReadiness(full || {}, me || {});

    res.json(response);
  } catch (err) {
    console.error("[checkr] Status error:", err);
    res.status(500).json({ error: "Failed to check background check status" });
  }
});

// ─── POST /api/checkr/webhook ───
// Receives webhook events from Checkr when report/invitation status changes
// This endpoint must be publicly accessible (no auth)
// Configure in Checkr Dashboard → Developer Settings → New Webhook → URL: https://yourinplace.com/api/checkr/webhook
// Body is parsed here (skipped in global middleware) so we can verify the signature against raw bytes.
// ─── v1.106.14 — an adverse Checkr result stops work and pages an admin ───
//
// Pete's rule: a caregiver who fails does not get jobs and is not invited to do anything until
// he has reviewed the check. blockPendingAdminReview does the stopping (see utils/caregiverBlock
// for what was broken); this adds the telling. post_adverse_action wrote an activity_feed row
// and no push at all, so "I am in the loop" depended on an admin happening to scroll their feed.
async function blockOnAdverse(db, candidateId, source, caregiverReason) {
  try {
    const result = await blockPendingAdminReview(db, {
      candidateId, reason: caregiverReason, source: `checkr:${source}`,
    });
    if (!result.blocked) {
      console.warn(`[checkr-webhook] ${source}: no caregiver profile for candidate ${candidateId}`);
      return result;
    }

    // ─── Nothing identifying on a lock screen ───
    //
    // The first version of this put the caregiver's name in the title and the reason in the
    // body: "Background check — Jane Smith blocked. post adverse action." That is a person's
    // background-check outcome, readable by anyone glancing at a phone on a table, and
    // tests/pushPhi.test.js caught it — correctly.
    //
    // The urgency survives without the identity: an admin learns someone was stopped and
    // whether they had been working, and everything else is in the data payload, behind the
    // unlock, where the admin screen reads it.
    const body = result.wasCleared
      ? "A caregiver who was cleared to work has been blocked. Open InPlace to review."
      : "A caregiver has been blocked pending review. Open InPlace to review.";

    const { sendPushToUser } = require("../utils/push");
    const admins = await db.prepare(
      "SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0"
    ).all();
    for (const admin of admins) {
      await sendPushToUser(db, admin.id,
        "Background check needs review",
        body,
        {
          type: "checkr_blocked",
          page: "admin", adminTab: "bgchecks", // v1.174.2
          userId: result.userId,
          source,
          wasCleared: result.wasCleared,
          vouchesRevoked: result.vouchesRevoked,
          page: "admin",
        }
      ).catch(() => {});
    }

    console.log(`[checkr-webhook] ${source}: blocked ${result.userId} (wasCleared=${result.wasCleared}, vouchesRevoked=${result.vouchesRevoked})`);
    return result;
  } catch (e) {
    // Never let the notification take down the block — but this must be loud, because a
    // silent failure here is a caregiver who failed and nobody knows.
    console.error(`[checkr-webhook] ${source}: block/notify failed:`, e.message);
    captureException(e, { where: `checkr: blockOnAdverse ${source}`, candidateId });
    throw e;
  }
}

// ─── linkUnknownCandidate (v1.131.0) ───
// Only acts when no caregiver profile carries this candidate id. Reads the candidate from Checkr's
// API (so this is Checkr's word, not a guess), then matches custom_id → users.id, else the email
// → a caregiver account with that email. Never overwrites a profile already linked to a
// different candidate. Never throws.
async function linkUnknownCandidate(db, candidateId, invitationId) {
  if (!candidateId) return null;
  try {
    const known = await db.prepare("SELECT user_id FROM caregiver_profiles WHERE checkr_candidate_id = ?").get(candidateId);
    if (known) return known.user_id;
    const cand = await checkrRequest("GET", `/candidates/${candidateId}`);
    let user = null;
    if (cand.custom_id) {
      user = await db.prepare("SELECT id FROM users WHERE id = ?").get(String(cand.custom_id));
    }
    if (!user && cand.email) {
      user = await db.prepare(
        "SELECT u.id FROM users u JOIN caregiver_profiles cp ON cp.user_id = u.id WHERE LOWER(u.email) = LOWER(?) AND COALESCE(u.is_demo, 0) = 0 LIMIT 1"
      ).get(String(cand.email));
    }
    if (!user) {
      console.warn(`[checkr-webhook] candidate ${candidateId} matches no InPlace caregiver`);
      return null;
    }
    const res = await db.prepare(`
      UPDATE caregiver_profiles
         SET checkr_candidate_id = ?,
             checkr_invitation_id = COALESCE(?, checkr_invitation_id),
             checkr_status = CASE WHEN checkr_status IS NULL OR checkr_status IN ('pending', 'initiated') THEN 'invitation_sent' ELSE checkr_status END,
             updated_at = NOW()
       WHERE user_id = ? AND (checkr_candidate_id IS NULL OR checkr_candidate_id = '')
    `).run(candidateId, invitationId, user.id);
    if (res.changes > 0) console.log(`[checkr-webhook] linked dashboard-ordered candidate ${candidateId} to user ${user.id}`);
    else console.warn(`[checkr-webhook] user ${user.id} is already linked to another candidate — not relinking ${candidateId}`);
    return res.changes > 0 ? user.id : null;
  } catch (e) {
    console.error("[checkr-webhook] candidate lookup failed:", e.message);
    return null;
  }
}

router.post("/webhook", express.raw({ type: "application/json", limit: "100kb" }), async (req, res) => {
  const db = await getDb();
  const rawBody = req.body; // Buffer (raw bytes)

  // Verify webhook signature if secret is configured
  const webhookSecret = process.env.CHECKR_WEBHOOK_SECRET;
  // v1.106.4 — this was `if (webhookSecret) { ...verify... }`, so with the variable unset the
  // whole verification block was skipped and an unauthenticated POST could set
  // is_background_checked = 1 for any candidate. The secret IS set on Railway today, which made
  // this latent rather than live — but "we currently happen to have configured it" is not a
  // control. payments.js:85 already fails closed on its Stripe secret; same shape here.
  //
  // v1.131.0 — Checkr signs webhooks with the account's SECRET API KEY (HMAC-SHA256 of the raw
  // body, X-Checkr-Signature). There is no separate "webhook secret" in Checkr's dashboard, so
  // CHECKR_WEBHOOK_SECRET only works while it happens to equal the API key — and the API key was
  // rotated on 10/21. Either key that is configured is accepted; neither configured still fails
  // closed. Accepting the live API key adds no attacker surface: anyone holding it can already
  // call Checkr as us.
  const apiKey = (process.env.CHECKR_API_KEY || "").trim();
  const secrets = [webhookSecret, apiKey].map((x) => (x || "").trim()).filter(Boolean);
  if (!secrets.length) {
    console.error("[checkr-webhook] neither CHECKR_WEBHOOK_SECRET nor CHECKR_API_KEY is set — refusing to process");
    return res.status(503).json({ error: "Webhook not configured" });
  }
  {
    const signature = req.headers["x-checkr-signature"];
    if (!signature) {
      console.warn("[checkr-webhook] Missing signature header");
      return res.status(401).json({ error: "Missing signature" });
    }
    // Checkr uses HMAC-SHA256 on the raw body
    const crypto = require("crypto");
    // Constant-time: a plain !== leaks where the first byte differs, one request at a time.
    const timingSafeEqual = (a, b) => {
      const ab = Buffer.from(String(a)), bb = Buffer.from(String(b));
      return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
    };
    const ok = secrets.some((secret) => {
      const expectedSig = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
      return timingSafeEqual(signature, expectedSig) || timingSafeEqual(signature, `sha256=${expectedSig}`);
    });
    if (!ok) {
      // Loud: a webhook we refuse is a confirmation that never lands, and every screen then
      // (correctly) keeps saying "not confirmed". Sentry makes the cause findable.
      console.warn("[checkr-webhook] Invalid signature");
      captureException(new Error("Checkr webhook signature did not verify against any configured key"), { where: "checkr: webhook signature" });
      return res.status(401).json({ error: "Invalid signature" });
    }
  }

  // Parse the raw body into JSON
  let body;
  try {
    body = JSON.parse(rawBody.toString());
  } catch (err) {
    console.error("[checkr-webhook] Invalid JSON body:", err.message);
    return res.status(400).json({ error: "Invalid JSON" });
  }

  const { type, data } = body;
  console.log(`[checkr-webhook] Event: ${type}`, JSON.stringify(data?.object || {}).substring(0, 200));

  // v1.131.0 — the evidence row. Signature has verified, so this is Checkr speaking. Written
  // before the handlers run; ids are read by object kind, because `object.id` is a report id on
  // report.* events, an invitation id on invitation.* and a candidate id on candidate.*.
  {
    const o = (data && data.object) || {};
    const kind = String(type || "").split(".")[0];
    // A check ordered from Checkr's dashboard (Pete, 11/18: "there's also a form open in checkr
    // that I can send it to her direct") carries a candidate id InPlace never saw. Ask Checkr who
    // the candidate is and attach them to the caregiver by our user id (custom_id) or email —
    // otherwise every handler below would match nothing and the result would land nowhere.
    await linkUnknownCandidate(db, kind === "candidate" ? o.id : o.candidate_id, kind === "invitation" ? o.id : null);
    await recordCheckrEvent(db, {
      source: "webhook", type, eventId: body.id || null,
      candidateId: kind === "candidate" ? o.id : (o.candidate_id || null),
      invitationId: kind === "invitation" ? o.id : (o.invitation_id || null),
      reportId: kind === "report" ? o.id : (o.report_id || null),
      status: o.status || null, result: o.result || null,
    });
  }

  // Log every webhook event to the database for debugging/certification
  try {
    const { v4: uuid } = require("uuid");
    await db.prepare(`
      INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata, created_at)
      VALUES (?, (SELECT id FROM users WHERE is_admin = 1 LIMIT 1), ?, ?, ?, ?, NOW())
    `).run(
      uuid(),
      "checkr_webhook",
      `Checkr: ${type}`,
      `Candidate: ${data?.object?.candidate_id || data?.object?.id || 'unknown'}, Status: ${data?.object?.status || 'n/a'}`,
      JSON.stringify({ type, object: data?.object })
    );
  } catch (logErr) {
    console.warn("[checkr-webhook] Failed to log event:", logErr.message);
  }

  try {
    switch (type) {
      // ─── Invitation completed — candidate filled out the Checkr form ───
      case "invitation.completed": {
        const { id: invitationId, candidate_id, estimated_completion_time } = data.object;
        console.log(`[checkr-webhook] Invitation completed: ${invitationId}, candidate: ${candidate_id}, eta: ${estimated_completion_time || 'none'}`);

        // Certification: store ETA from invitation if available
        if (estimated_completion_time) {
          await db.prepare(
            "UPDATE caregiver_profiles SET checkr_status = 'processing', checkr_eta = ?, updated_at = NOW() WHERE checkr_invitation_id = ? OR checkr_candidate_id = ?"
          ).run(estimated_completion_time, invitationId, candidate_id);
        } else {
          await db.prepare(
            "UPDATE caregiver_profiles SET checkr_status = 'processing', updated_at = NOW() WHERE checkr_invitation_id = ? OR checkr_candidate_id = ?"
          ).run(invitationId, candidate_id);
        }

        // Notify admins that a candidate submitted their background check form
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_invitation_id = ? OR cp.checkr_candidate_id = ?"
          ).get(invitationId, candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `📋 Background check submitted — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) completed the Checkr invitation form. Report is now processing.`
            : `Checkr candidate ${candidate_id} completed the invitation form. Report is now processing.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_submitted", title, msg, JSON.stringify({ invitationId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          // Push notification to admins
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (report complete)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Invitation completed alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_invitation_completed",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { invitationId, candidateId: candidate_id },
          severity: "info",
        });
        break;
      }

      // ─── Report completed — background check is done ───
      case "report.completed": {
        const report = data.object;
        const { id: reportId, candidate_id, status, result } = report;
        console.log(`[checkr-webhook] Report completed: ${reportId}, candidate: ${candidate_id}, status: ${status}, result: ${result}`);

        // Checkr report.completed: status = "complete" (lifecycle), result = "clear" | "consider" (finding)
        const actualResult = result || status;
        const cleared = actualResult === "clear";
        const checkrStatus = cleared ? "clear" : (actualResult === "consider" ? "consider" : actualResult);

        const updated = await db.prepare(
          `UPDATE caregiver_profiles SET
            checkr_status = ?,
            checkr_report_id = ?,
            is_background_checked = ?,
            updated_at = NOW()
          WHERE checkr_candidate_id = ?`
        ).run(checkrStatus, reportId, cleared ? 1 : 0, candidate_id);

        if (updated.changes > 0) {
          console.log(`[checkr-webhook] Caregiver profile updated — cleared: ${cleared}`);

          // Alert admins for ALL report completions (clear and non-clear)
          try {
            const { v4: uuid } = require("uuid");
            const cgProfile = await db.prepare(
              "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
            ).get(candidate_id);
            if (cgProfile) {
              const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
              const icon = cleared ? '✅' : '🔍';
              const eventType = cleared ? "checkr_cleared" : "checkr_flagged";
              const title = `${icon} Background check: ${actualResult.toUpperCase()} — ${cgProfile.first_name} ${cgProfile.last_name}`;
              const msg = cleared
                ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) passed their background check. They're cleared for sessions.`
                : `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) background check returned "${actualResult}". Review in Admin → BG Checks.`;
              for (const admin of admins) {
                await db.prepare(
                  "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
                ).run(uuid(), admin.id, eventType, title, msg, JSON.stringify({ reportId, candidateId: candidate_id, status: actualResult, userId: cgProfile.user_id }));
              }
              try {
                const { sendPushToUser } = require("../utils/push");
                if (sendPushToUser) {
                  for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
                }
              } catch (e) { captureException(e, { where: "checkr: admin alert push (invitation)" }); }
            }
          } catch (alertErr) {
            console.error("[checkr-webhook] Admin alert error:", alertErr.message);
          }
        } else {
          console.warn(`[checkr-webhook] No caregiver found for candidate ${candidate_id}`);
        }

        writeAuditLog({
          action: cleared ? "checkr_cleared" : "checkr_flagged",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id, status, result },
          severity: cleared ? "info" : "warning",
        });
        break;
      }

      // ─── Report updated (e.g., additional screening results came in) ───
      case "report.updated": {
        const report = data.object;
        const { id: reportId, candidate_id, status, result, estimated_completion_time } = report;
        const updatedResult = result || status;
        console.log(`[checkr-webhook] Report updated: ${reportId}, status: ${status}, result: ${result}, eta: ${estimated_completion_time || 'none'}`);

        const cleared = updatedResult === "clear";
        const updatedStatus = cleared ? "clear" : (updatedResult === "consider" ? "consider" : updatedResult);

        // Certification: store ETA if provided by Checkr
        if (estimated_completion_time) {
          await db.prepare(
            `UPDATE caregiver_profiles SET
              checkr_status = ?,
              checkr_report_id = ?,
              is_background_checked = ?,
              checkr_eta = ?,
              updated_at = NOW()
            WHERE checkr_candidate_id = ?`
          ).run(updatedStatus, reportId, cleared ? 1 : 0, estimated_completion_time, candidate_id);
        } else {
          await db.prepare(
            `UPDATE caregiver_profiles SET
              checkr_status = ?,
              checkr_report_id = ?,
              is_background_checked = ?,
              updated_at = NOW()
            WHERE checkr_candidate_id = ?`
          ).run(updatedStatus, reportId, cleared ? 1 : 0, candidate_id);
        }
        break;
      }

      // ─── Invitation expired — candidate didn't complete in time ───
      case "invitation.expired": {
        const { id: invitationId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Invitation expired: ${invitationId}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'invitation_expired', updated_at = NOW() WHERE checkr_invitation_id = ?"
        ).run(invitationId);

        // Notify admins about expired invitation
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_invitation_id = ?"
          ).get(invitationId);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `⏰ Background check expired — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) didn't complete the Checkr invitation in time. You may need to resend.`
            : `Checkr invitation ${invitationId} expired. Candidate didn't complete in time.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_expired", title, msg, JSON.stringify({ invitationId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (report created)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Invitation expired alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_invitation_expired",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { invitationId, candidateId: candidate_id },
          severity: SEVERITY.WARNING,
        });
        break;
      }

      // ─── Report suspended (e.g., SSN mismatch, requires candidate action) ───
      case "report.suspended": {
        const report = data.object;
        const { id: reportId, candidate_id, status } = report;
        console.log(`[checkr-webhook] Report suspended: ${reportId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'suspended', checkr_report_id = ?, updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(reportId, candidate_id);
        // v1.106.14 — and actually stop them working. Setting the status alone left
        // is_background_checked untouched, and that is the column every work gate reads.
        await blockOnAdverse(db, candidate_id, "suspended",
          "Your background check is suspended and under review.");

        // Notify admins — this is an action item, candidate needs to fix something
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
          ).get(candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `⚠️ Background check suspended — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) background check is ON HOLD. Checkr found an issue (likely SSN mismatch). The candidate has been emailed to correct it.`
            : `Checkr report ${reportId} is suspended. Candidate needs to resolve an exception (likely SSN mismatch).`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_suspended", title, msg, JSON.stringify({ reportId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (report pending)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Report suspended alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_suspended",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: SEVERITY.WARNING,
        });
        break;
      }

      // ─── Report resumed (e.g., candidate corrected SSN) ───
      case "report.resumed": {
        const report = data.object;
        const { id: reportId, candidate_id } = report;
        console.log(`[checkr-webhook] Report resumed: ${reportId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'processing', updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(candidate_id);

        // Notify admins — good news, candidate fixed the issue
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
          ).get(candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `🔄 Background check resumed — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) resolved their exception. Background check is processing again.`
            : `Checkr report ${reportId} has resumed processing after the candidate resolved the exception.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_resumed", title, msg, JSON.stringify({ reportId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (report engaged)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Report resumed alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_resumed",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: "info",
        });
        break;
      }

      // ─── Candidate engaged with adverse action ───
      case "report.pre_adverse_action": {
        const { id: reportId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Pre-adverse action: ${reportId}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'adverse_action', updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(candidate_id);
        // v1.106.14 — pre-adverse means the report contains something disqualifying and the
        // clock has started. Hold work now rather than after the notice period: this branch
        // used to set a string and not even tell an admin.
        await blockOnAdverse(db, candidate_id, "pre_adverse_action",
          "Your background check is under review.");

        writeAuditLog({
          action: "checkr_adverse_action",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: "critical",
        });
        break;
      }

      // ─── Report disputed by candidate ───
      case "report.disputed": {
        const report = data.object;
        const { id: reportId, candidate_id } = report;
        console.log(`[checkr-webhook] Report disputed: ${reportId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'disputed', updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(candidate_id);

        // Notify admins
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
          ).get(candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `⚖️ Background check disputed — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) is disputing their background check results. Check Checkr dashboard for details.`
            : `Checkr report ${reportId} has been disputed by the candidate.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_disputed", title, msg, JSON.stringify({ reportId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (adverse action)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Report disputed alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_disputed",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: SEVERITY.WARNING,
        });
        break;
      }

      // ─── Invitation created — Checkr sent the invitation ───
      case "invitation.created": {
        const { id: invitationId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Invitation created: ${invitationId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'invitation_sent', checkr_invitation_id = ?, updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(invitationId, candidate_id);

        writeAuditLog({
          action: "checkr_invitation_created",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { invitationId, candidateId: candidate_id },
          severity: "info",
        });
        break;
      }

      // ─── Invitation deleted/canceled ───
      case "invitation.deleted": {
        const { id: invitationId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Invitation canceled: ${invitationId}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'invitation_canceled', updated_at = NOW() WHERE checkr_invitation_id = ? OR checkr_candidate_id = ?"
        ).run(invitationId, candidate_id);

        writeAuditLog({
          action: "checkr_invitation_canceled",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { invitationId, candidateId: candidate_id },
          severity: "info",
        });
        break;
      }

      // ─── Post-adverse action — 7 days passed since pre-adverse, no dispute → "Did Not Pass" ───
      case "report.post_adverse_action": {
        const { id: reportId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Post-adverse action: ${reportId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'did_not_pass', updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(candidate_id);
        // v1.106.14 — the definitive one, and the one that most needed this.
        await blockOnAdverse(db, candidate_id, "post_adverse_action",
          "Your background check is under review.");

        // Notify admins
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
          ).get(candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `🚫 Background check: DID NOT PASS — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) did not pass the adverse action review period (7 days, no dispute). They should not be assigned to sessions.`
            : `Checkr report ${reportId} post-adverse action complete — candidate did not pass.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_did_not_pass", title, msg, JSON.stringify({ reportId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
        } catch (alertErr) {
          console.error("[checkr-webhook] Post-adverse action alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_post_adverse_action",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: "critical",
        });
        break;
      }

      // ─── Report engaged — adjudicator marked as "engaged" (maps to Clear per cert guide) ───
      case "report.engaged": {
        const { id: reportId, candidate_id } = data.object;
        console.log(`[checkr-webhook] Report engaged: ${reportId}, candidate: ${candidate_id}`);

        // Per certification guide: report.engaged maps to "Clear" partner status
        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'clear', is_background_checked = 1, checkr_report_id = ?, updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(reportId, candidate_id);

        writeAuditLog({
          action: "checkr_engaged",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: "info",
        });
        break;
      }

      // ─── Report canceled (fully canceled background check) ───
      case "report.canceled": {
        const report = data.object;
        const { id: reportId, candidate_id } = report;
        console.log(`[checkr-webhook] Report canceled: ${reportId}, candidate: ${candidate_id}`);

        await db.prepare(
          "UPDATE caregiver_profiles SET checkr_status = 'canceled', is_background_checked = 0, checkr_report_id = ?, updated_at = NOW() WHERE checkr_candidate_id = ?"
        ).run(reportId, candidate_id);

        // Notify admins — the background check was fully canceled
        try {
          const { v4: uuid } = require("uuid");
          const cgProfile = await db.prepare(
            "SELECT cp.user_id, u.first_name, u.last_name, u.email FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE cp.checkr_candidate_id = ?"
          ).get(candidate_id);
          const candidateName = cgProfile ? `${cgProfile.first_name} ${cgProfile.last_name}` : `Candidate ${(candidate_id || '').substring(0, 12)}`;
          const title = `❌ Background check canceled — ${candidateName}`;
          const msg = cgProfile
            ? `${cgProfile.first_name} ${cgProfile.last_name} (${cgProfile.email}) background check has been fully canceled. A new background check will need to be initiated if needed.`
            : `Checkr report ${reportId} has been canceled. A new invitation must be sent to restart the process.`;
          const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
          for (const admin of admins) {
            await db.prepare(
              "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
            ).run(uuid(), admin.id, "checkr_canceled", title, msg, JSON.stringify({ reportId, candidateId: candidate_id, userId: cgProfile?.user_id }));
          }
          try {
            const { sendPushToUser } = require("../utils/push");
            if (sendPushToUser) {
              for (const admin of admins) { await sendPushToUser(db, admin.id, title, msg.substring(0, 100), ADMIN_BG_PUSH); }
            }
          } catch (e) { captureException(e, { where: "checkr: admin alert push (manual review)" }); }
        } catch (alertErr) {
          console.error("[checkr-webhook] Report canceled alert error:", alertErr.message);
        }

        writeAuditLog({
          action: "checkr_canceled",
          endpoint: "/api/checkr/webhook",
          method: "POST",
          details: { reportId, candidateId: candidate_id },
          severity: SEVERITY.WARNING,
        });
        break;
      }

      default:
        console.log(`[checkr-webhook] Unhandled event type: ${type}`);
    }

    // Always return 200 so Checkr doesn't retry
    res.json({ received: true });

  } catch (err) {
    console.error("[checkr-webhook] Processing error:", err);
    // Still return 200 — we don't want Checkr retrying on our error
    res.json({ received: true, error: "Processing error logged" });
  }
});

// ─── POST /api/checkr/admin/sync-statuses ───
// Re-fetch report results from Checkr API and fix stored statuses
router.post("/admin/sync-statuses", authenticate, async (req, res) => {
  const db = await getDb();
  if (!req.isAdmin) {
    const adminCheck = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(req.user.id);
    if (!adminCheck?.is_admin) return res.status(403).json({ error: "Admin only" });
  }

  try {
    const candidates = await db.prepare(
      "SELECT checkr_candidate_id, checkr_report_id, checkr_status FROM caregiver_profiles WHERE checkr_report_id IS NOT NULL"
    ).all();

    let updated = 0;
    const details = [];
    for (const c of candidates) {
      try {
        const report = await checkrRequest("GET", `/reports/${c.checkr_report_id}`);
        const actualResult = report.result || report.status;
        const cleared = actualResult === "clear";
        const newStatus = cleared ? "clear" : (actualResult === "consider" ? "consider" : actualResult);

        details.push({
          candidate: c.checkr_candidate_id,
          reportId: c.checkr_report_id,
          oldStatus: c.checkr_status,
          apiStatus: report.status,
          apiResult: report.result,
          newStatus,
        });

        if (newStatus !== c.checkr_status) {
          await db.prepare(
            "UPDATE caregiver_profiles SET checkr_status = ?, is_background_checked = ?, updated_at = NOW() WHERE checkr_report_id = ?"
          ).run(newStatus, cleared ? 1 : 0, c.checkr_report_id);
          updated++;
          console.log(`[checkr-sync] ${c.checkr_candidate_id}: ${c.checkr_status} → ${newStatus}`);
        }
      } catch (err) {
        console.warn(`[checkr-sync] Failed for report ${c.checkr_report_id}:`, err.message);
      }
    }

    res.json({ ok: true, checked: candidates.length, updated, details });
  } catch (err) {
    console.error("[checkr-sync] Error:", err);
    res.status(500).json({ error: "Sync failed" });
  }
});

// ─── GET /api/checkr/admin/candidates ───
// Admin view of all Checkr-related caregiver statuses
router.get("/admin/candidates", authenticate, async (req, res) => {
  const db = await getDb();
  if (!req.isAdmin) {
    const adminCheck = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(req.user.id);
    if (!adminCheck?.is_admin) return res.status(403).json({ error: "Admin only" });
  }

  try {
    const candidates = await db.prepare(`
      SELECT
        cp.user_id, cp.legal_first_name, cp.legal_last_name, cp.date_of_birth,
        cp.checkr_status, cp.checkr_candidate_id, cp.checkr_invitation_id, cp.checkr_report_id,
        cp.is_background_checked, cp.background_check_paid, cp.background_check_consent,
        cp.onboarding_complete, cp.checkr_eta,
        cp.bg_check_requested_at, cp.bg_check_approved_at,
        COALESCE(cp.bg_check_admin_approved, 0) AS bg_check_admin_approved,
        u.email, u.first_name, u.last_name
      FROM caregiver_profiles cp
      JOIN users u ON cp.user_id = u.id
      /* v1.104.9 — two fixes:
         (1) precedence bug: the AND is_demo=0 only bound to the first OR term,
             so demo caregivers with a candidate/vouch leaked in and (worse) the
             demo guard didn't actually apply to most rows. Parenthesized now.
         (2) a caregiver being VOUCHED (trusted friend, BG check waived) never
             enters the Checkr pipeline, so the old list couldn't show them and
             there was no card to vouch on. Include anyone who has meaningfully
             onboarded (completed onboarding, or entered their legal name in the
             BG-info step) so the admin can always find + vouch for them. Empty
             auto-created stubs (null legal name, no consent) stay excluded. */
      WHERE COALESCE(u.is_demo, 0) = 0 /* demo caregivers out of the BG admin page */
        AND (
          cp.background_check_consent = 1
          OR cp.checkr_candidate_id IS NOT NULL
          OR cp.is_background_checked = 1
          OR COALESCE(cp.bg_check_admin_approved, 0) = 1
          OR cp.onboarding_complete = 1
          OR cp.legal_first_name IS NOT NULL
          /* v1.105.63 — two more ways to be a real caregiver rather than a stub.
             The v1.104.9 note above got the problem right and the fix half-right: it
             reached people who had TYPED THEIR LEGAL NAME, which is collected inside the
             background-check step. So the only route onto this page ran through the very
             pipeline a vouch exists to keep someone OUT of — to waive a caregiver's
             background check you first had to make them start one.
             The real case: a caregiver whose fee an admin had waived, with Stripe
             connected, was invisible here — so there was no card to vouch on, and the
             waiver the admin had already granted did nothing but push her one step
             further into Checkr. Paying the fee (or being granted a waiver of it) and
             connecting a bank account are both unambiguous signals of a real person.
             Empty auto-created stubs still have none of these. */
          OR cp.background_check_paid = 1
          OR cp.stripe_onboard_complete = 1
          OR EXISTS (SELECT 1 FROM bg_admin_vouches v WHERE v.caregiver_user_id = cp.user_id AND v.revoked_at IS NULL)
        )
      ORDER BY cp.updated_at DESC
    `).all();

    // v1.64.0: attach active vouches + flag hand-set "cleared" rows that have
    // no Checkr report behind them (candidates for convert-to-vouch).
    const allVouches = await db.prepare(`
      SELECT v.id, v.caregiver_user_id, v.family_user_id, v.note, v.created_at,
             fu.first_name || ' ' || fu.last_name AS family_name
      FROM bg_admin_vouches v JOIN users fu ON fu.id = v.family_user_id
      WHERE v.revoked_at IS NULL
    `).all();
    // v1.131.0 — what Checkr has actually confirmed, per caregiver. The admin list shows these
    // dates and nothing else as fact.
    const evidence = await evidenceForMany(db, candidates.map((c) => c.user_id));
    for (const c of candidates) {
      c.vouches = allVouches.filter((v) => v.caregiver_user_id === c.user_id);
      c.manually_set_no_report = !!c.is_background_checked && !c.checkr_report_id;
      c.evidence = evidence.get(c.user_id);
      c.phase = phaseFor(c.checkr_status, !!c.is_background_checked);
      // v1.161.1 — what Checkr still needs before a form can go out, so the page says
      // "waiting on her" instead of offering a Send that can only fail. The date itself
      // never leaves the server.
      c.missing = require("../utils/bgCheckRequest").readiness(c, c).missing;
      delete c.date_of_birth;
    }

    res.json({ candidates });
  } catch (err) {
    console.error("[checkr] Admin candidates error:", err);
    res.status(500).json({ error: "Failed to fetch candidates" });
  }
});

// ─── approveAndSend (v1.132.0) — Pete's approval, then Checkr's form ───
// The approval is recorded only if Checkr actually accepts the invitation: an "approved" that
// never reached Checkr is exactly the kind of claim v1.131.0 removed. The caregiver is told.
async function approveAndSend(db, targetUserId, adminUserId) {
  const out = await sendInvitation(db, targetUserId, { actor: "admin" });
  if (out.code === 200 && out.body.status === "invitation_sent") {
    await db.prepare(`
      UPDATE caregiver_profiles
         SET bg_check_approved_at = NOW(), bg_check_approved_by = ?,
             bg_check_requested_at = COALESCE(bg_check_requested_at, NOW()), updated_at = NOW()
       WHERE user_id = ?
    `).run(adminUserId, targetUserId);
    try {
      const { sendPushToUser } = require("../utils/push");
      await sendPushToUser(db, targetUserId,
        "Background check approved",
        "Checkr's form is ready. Open InPlace to finish it.",
        { type: "bg_check_approved", page: "account", tab: "payments" }
      ).catch(() => {});
    } catch (e) { /* the screen says it either way */ }
  }
  return out;
}

// ─── POST /api/checkr/admin/requests/:userId/approve — the Needs-you card's one tap ───
router.post("/admin/requests/:userId/approve", authenticate, async (req, res) => {
  const db = await getDb();
  const admin = await db.prepare("SELECT is_admin, email FROM users WHERE id = ?").get(req.user.id);
  if (!admin?.is_admin) return res.status(403).json({ error: "Admin only" });
  if (!(await bgChecksEnabled())) {
    return res.status(503).json({ error: "Background checks are switched off (Admin → BG Checks)." });
  }
  try { getCheckrKey(); } catch {
    return res.status(503).json({ error: "CHECKR_API_KEY is not configured." });
  }
  const target = await db.prepare("SELECT id, COALESCE(is_demo, 0) AS is_demo FROM users WHERE id = ?").get(req.params.userId);
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.is_demo) return res.status(400).json({ error: "Demo accounts can't be sent to Checkr." });
  const out = await approveAndSend(db, target.id, req.user.id);
  writeAuditLog({
    userId: req.user.id, userEmail: admin.email, userRole: "admin",
    action: "bg_check_request_approved", endpoint: "/api/checkr/admin/requests/:userId/approve", method: "POST",
    details: { targetUserId: target.id, code: out.code, invitationId: out.body.invitationId || null },
    severity: out.code === 200 ? "info" : "warning",
  });
  // The card reads `error` on a failure; say what Checkr said.
  if (out.code !== 200 && out.body.detail) out.body.error = `${out.body.error} (${out.body.detail})`;
  return res.status(out.code).json(out.body);
});

// ─── POST /api/checkr/admin/requests/:userId/remind — v1.161.1 ───
//
// Pete, 11/25: "it keeps showing up as 'Tina's requesting a BG check'. It won't stay cleared
// out." Tina had asked, but her legal name and date of birth were not on file, and Checkr
// refuses a candidate without them. The card's only button was "Approve ›", which opened the
// admin page, whose "Send Checkr form" then failed on the missing details. Nothing an admin
// could press moved it. The card now does the one useful thing: it nudges the caregiver to add
// them, and puts itself away for 3 days. It comes back if she still hasn't, and turns into a
// one-tap Approve once she has.
router.post("/admin/requests/:userId/remind", authenticate, async (req, res) => {
  const db = await getDb();
  const admin = await db.prepare("SELECT is_admin, email FROM users WHERE id = ?").get(req.user.id);
  if (!admin?.is_admin) return res.status(403).json({ error: "Admin only" });
  const target = await db.prepare(
    "SELECT id, first_name, email, phone, COALESCE(is_demo, 0) AS is_demo FROM users WHERE id = ?"
  ).get(req.params.userId);
  if (!target) return res.status(404).json({ error: "User not found" });
  const profile = await db.prepare(
    "SELECT legal_first_name, legal_middle_name, legal_last_name, date_of_birth, zip FROM caregiver_profiles WHERE user_id = ?"
  ).get(target.id);
  if (!profile) return res.status(404).json({ error: "Caregiver profile not found" });
  const { readiness } = require("../utils/bgCheckRequest");
  const { missing } = readiness(profile, target);
  // Everything is on file: the card should be an Approve, not a reminder. A real refusal.
  if (!missing.length) return res.status(409).json({ done: false, error: "Nothing is missing any more. Approve it instead." });

  if (!target.is_demo) {
    try {
      // No details in the push itself: lock screens (v1.105.39).
      const { sendPushToUser } = require("../utils/push");
      await sendPushToUser(db, target.id,
        "Background check",
        "InPlace needs a couple of details before your background check can start. Open InPlace to add them.",
        { type: "bg_check_details_needed", page: "account", tab: "payments" }
      ).catch(() => {});
      await db.prepare(
        "INSERT INTO activity_feed (id, family_user_id, event_type, title, message, metadata) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(require("uuid").v4(), target.id, "bg_check_details_needed",
        "Your background check needs a couple of details",
        `Add your ${missing.join(" and ")} in My Account → Background Check, and InPlace can send Checkr's form.`,
        JSON.stringify({ missing }));
    } catch (e) {
      console.error("[checkr] remind failed:", e.message);
      return res.status(500).json({ error: "Could not send the reminder." });
    }
  }
  await db.prepare(`
    INSERT INTO nudge_snoozes (id, user_id, kind, ref, snoozed_until)
    VALUES (?, ?, 'bgCheckRequest', ?, NOW() + INTERVAL '3 days')
    ON CONFLICT (user_id, kind, ref) DO UPDATE SET snoozed_until = EXCLUDED.snoozed_until
  `).run(require("uuid").v4(), req.user.id, target.id);
  writeAuditLog({
    userId: req.user.id, userEmail: admin.email, userRole: "admin",
    action: "bg_check_details_reminded", endpoint: "/api/checkr/admin/requests/:userId/remind", method: "POST",
    details: { targetUserId: target.id, missing }, severity: "info",
  });
  return res.json({ success: true, missing, firstName: target.first_name || null });
});

// ─── POST /api/checkr/admin/send-invitation/:userId — Admin: email her the Checkr form ───
//
// Pete, 11/18: "do something that allows me to send them an email on file to complete their
// background check. Because I have to be able to test it before I tell paying customers 'it
// works!'" Same sendInvitation() the caregiver's own button uses, to the email on her account,
// billed to InPlace's Checkr account. Works on Pete's own caregiver profile, which is how he
// tests it end to end.
router.post("/admin/send-invitation/:userId", authenticate, async (req, res) => {
  const db = await getDb();
  const admin = await db.prepare("SELECT is_admin, email FROM users WHERE id = ?").get(req.user.id);
  if (!admin?.is_admin) return res.status(403).json({ error: "Admin only" });
  if (!(await bgChecksEnabled())) {
    return res.status(503).json({ error: "Background checks are switched off (Admin → BG Checks)." });
  }
  try { getCheckrKey(); } catch {
    return res.status(503).json({ error: "CHECKR_API_KEY is not configured." });
  }
  const target = await db.prepare("SELECT id, COALESCE(is_demo, 0) AS is_demo FROM users WHERE id = ?").get(req.params.userId);
  if (!target) return res.status(404).json({ error: "User not found" });
  // Dev Rule 7's cousin: a demo person must never become a billed Checkr order.
  if (target.is_demo) return res.status(400).json({ error: "Demo accounts can't be sent to Checkr." });

  const out = await approveAndSend(db, target.id, req.user.id);
  writeAuditLog({
    userId: req.user.id, userEmail: admin.email, userRole: "admin",
    action: "checkr_invitation_sent_by_admin", endpoint: "/api/checkr/admin/send-invitation", method: "POST",
    details: { targetUserId: target.id, code: out.code, invitationId: out.body.invitationId || null },
    severity: out.code === 200 ? "info" : "warning",
  });
  return res.status(out.code).json(out.body);
});

// ─── POST /api/checkr/test-candidate — Admin: test with mock candidate data ───
// For Checkr certification testing only. Creates candidate + invitation with mock data.
router.post("/test-candidate", authenticate, async (req, res) => {
  // Admin only
  const db = await getDb();
  const user = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(req.user.id);
  if (!user?.is_admin) return res.status(403).json({ error: "Admin only" });

  try {
    getCheckrKey();
  } catch {
    return res.status(503).json({ error: "CHECKR_API_KEY not configured" });
  }

  const { first_name, last_name, email, ssn, dob, zipcode, driver_license_number, driver_license_state, work_locations, city, state } = req.body;

  if (!first_name || !last_name || !email) {
    return res.status(400).json({ error: "first_name, last_name, and email are required" });
  }

  // Build work_locations — Checkr staging requires this
  const locations = work_locations || [{ city: city || "Radford", state: state || "VA", country: "US" }];

  try {
    // Step 1: Create candidate WITH work_locations (required by Checkr for compliance)
    console.log(`[checkr-test] Creating candidate: ${first_name} ${last_name}`);
    const candidateBody = {
      first_name,
      last_name,
      email,
      ssn: ssn || undefined,
      dob: dob || undefined,
      zipcode: zipcode || undefined,
      work_locations: locations,
      driver_license_number: driver_license_number || undefined,
      driver_license_state: driver_license_state || undefined,
    };
    console.log(`[checkr-test] Candidate body:`, JSON.stringify(candidateBody));
    const candidate = await checkrRequest("POST", "/candidates", candidateBody);
    console.log(`[checkr-test] Candidate created: ${candidate.id}`);

    // Step 2: Create invitation WITH work_locations
    const { slug: packageSlug } = await resolvePackage();
    const invitation = await checkrRequest("POST", "/invitations", {
      candidate_id: candidate.id,
      package: packageSlug,
      work_locations: locations,
    });
    console.log(`[checkr-test] Invitation created: ${invitation.id}, url: ${invitation.invitation_url}`);

    // Step 3: Create a test user + caregiver profile linked to this Checkr candidate
    // so webhooks can update the profile when results come back
    const { v4: uuid } = require("uuid");
    const testUserId = uuid();
    const testEmail = `test-${first_name.toLowerCase()}-${last_name.toLowerCase()}-${Date.now()}@checkr-mock.inplace`;

    // Create test user
    try {
      await db.prepare(
        "INSERT INTO users (id, email, first_name, last_name, role, password_hash, is_active, is_demo) VALUES (?, ?, ?, ?, 'caregiver', 'checkr-test-no-login', 1, 0)"
      ).run(testUserId, testEmail, first_name, last_name);
      console.log(`[checkr-test] Created test user: ${testEmail}`);
    } catch (userErr) {
      console.warn(`[checkr-test] User creation failed:`, userErr.message);
    }

    // Create caregiver profile linked to Checkr candidate — separate try so it runs even if user already existed
    try {
      await db.prepare(`
        INSERT INTO caregiver_profiles (id, user_id, legal_first_name, legal_last_name, date_of_birth,
          checkr_candidate_id, checkr_invitation_id, checkr_status, background_check_consent, background_check_paid, hourly_rate)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'invitation_sent', 1, 1, 25)
      `).run(uuid(), testUserId, first_name, last_name, dob || null, candidate.id, invitation.id);
      console.log(`[checkr-test] Created profile linked to candidate ${candidate.id}`);
    } catch (profileErr) {
      // If profile creation fails, try updating existing profile with the new candidate ID
      try {
        const existing = await db.prepare("SELECT id FROM caregiver_profiles WHERE user_id = ?").get(testUserId);
        if (existing) {
          await db.prepare("UPDATE caregiver_profiles SET checkr_candidate_id = ?, checkr_invitation_id = ?, checkr_status = 'invitation_sent' WHERE user_id = ?")
            .run(candidate.id, invitation.id, testUserId);
          console.log(`[checkr-test] Updated existing profile with candidate ${candidate.id}`);
        }
      } catch (updateErr) {
        console.error(`[checkr-test] Profile creation AND update failed:`, profileErr.message, updateErr.message);
      }
    }

    res.json({
      success: true,
      candidateId: candidate.id,
      invitationId: invitation.id,
      invitationUrl: invitation.invitation_url,
      testUserId,
      package: packageSlug,
      message: `Check your email at ${email} for the Checkr invitation link. Test profile created — webhooks will update status.`,
    });
  } catch (err) {
    console.error("[checkr-test] Error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/checkr/admin/packages ───
// List available Checkr packages (admin diagnostic)
router.get("/admin/packages", authenticate, async (req, res) => {
  const db = await getDb();
  const adminCheck = await db.prepare("SELECT is_admin FROM users WHERE id = ?").get(req.user.id);
  if (!adminCheck?.is_admin) return res.status(403).json({ error: "Admin only" });
  try {
    getCheckrKey();
    const pkgs = await checkrRequest("GET", "/packages");
    res.json(pkgs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

// v1.131.0 — payments.js sends the form straight after a paid fee, through the same function.
module.exports.sendInvitation = sendInvitation;
