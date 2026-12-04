// ─── Session Accountability System ───
// Handles: payment authorization (24hrs before), late check-in resolution,
// no-show handling, family no-show, review gating, and session disputes.

const express = require("express");
const { v4: uuid } = require("uuid");
const { getDb } = require("../models/database");
const { authenticate, requireRole } = require("../middleware/auth");
const { calculateSessionCost, SURCHARGE_PLATFORM_SHARE } = require("../utils/rateCalculator");
const { getNowInZone, buildDateTimeInZone, zonedDateTimeToInstant } = require("../utils/timezone");
const { sendPushToUser } = require("./push");
const ticketRouter = require("./tickets");
const { captureException } = require("../utils/sentry");
const { caregiverIdentityVerified } = require("../utils/identity");
const { resolveHoldMethod, resolveBankMethod, isCreditCard, describePaymentMethod } = require("../utils/paymentMethod");

// emitToUser injected from server.js at startup
let _emitToUser = null;
function setEmitToUser(fn) { _emitToUser = fn; }

const router = express.Router();
router.use(authenticate);

// ─── v1.106.18 — the fee the family is QUOTED and the fee we CHARGE must be one number ───
//
// This file computed the platform fee from a hardcoded 20 while the quote side —
// sessions.js cost-preview, sessions.js booking, dashboard.js — read
// platform_settings.platform_fee_percent through getPlatformFeePercent(db). There is a live
// admin endpoint, PUT /api/admin/financials/platform-fee, that writes that setting and accepts
// anything from 0 to 50.
//
// So the moment anyone moved that dial, the family would be shown one fee and charged another,
// and the caregiver's payout would be computed against a percentage nobody had agreed. Nothing
// would have failed; the numbers would simply have stopped matching.
//
// Latent while the setting says 20, which is the default. Not a reason to leave it.
const { getPlatformFeePercent, lockSessionFeePercent } = require("../utils/platformFee");
const { familyChargeFor, planCapture, visitCardFeeCents } = require("../utils/pricing"); // v1.107.0
// v1.128.0 — "late" now comes from the visit's flex terms; see utils/checkinWindow.js.
const { arrivalWindowMinutes, checkInDeadlineMinutes, noShowCancelMinutes } = require("../utils/checkinWindow");
const FAMILY_NO_SHOW_WAIT_MINUTES = 30;

// ─── Stripe initialization (shared with payments.js) ───
let _stripe = null;
function getStripe() {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY || process.env.stripe_secret_key;
    if (!key) throw new Error("STRIPE_SECRET_KEY not configured");
    _stripe = require("stripe")(key);
  }
  return _stripe;
}

// ═══════════════════════════════════════════════════════════════════
// 1. PAYMENT AUTHORIZATION — Called by server poller 24hrs before session
// ═══════════════════════════════════════════════════════════════════

/**
 * Authorize payment for a session (called internally by the poller, not by API).
 * Creates a Stripe PaymentIntent with capture_method: 'manual' (hold, don't charge).
 * Returns { success, paymentIntentId } or { error }.
 */
async function authorizeSessionPayment(sessionId, opts = {}) {
  {
    const dbGuard = await getDb();
    if (await isDemoSession(dbGuard, sessionId)) {
      console.warn(`[accountability] BLOCKED authorize for demo session ${String(sessionId).slice(0, 8)} — Dev Rule #7`);
      return { error: "demo_session_blocked" };
    }
  }
  // v1.117.0 — outside the try, so a decline can name the card it was.
  let pm = null;
  const holdDecline = require("../utils/holdDecline");
  try {
    const db = await getDb();
    const stripe = getStripe();

    const session = await db.prepare(`
      SELECT cs.*, cp.stripe_account_id, cp.stripe_onboard_complete,
        cp.hourly_rate, cp.rate_daytime, cp.rate_nighttime, cp.rate_overnight,
        cp.user_id AS caregiver_user_id, cp.identity_verified,
        u2.first_name || ' ' || u2.last_name AS caregiver_name,
        cr.first_name || ' ' || cr.last_name AS recipient_name,
        fam.stripe_customer_id,
        ct.billing_user_id,
        bill.stripe_customer_id AS billing_stripe_customer_id
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u2 ON cp.user_id = u2.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      LEFT JOIN users fam ON cs.family_user_id = fam.id
      -- v1.106.11 — the billing_user_id IS NOT NULL filter. Without it, a recipient with more
      -- than one care_teams row could match the one whose billing contact is unset, .get()
      -- would take that arbitrary row, and the payer would silently fall back to
      -- family_user_id — the same "no filter, no LIMIT, take whichever" shape that put
      -- personal DMs in the InPlace Support thread (v1.105.102). payments.js has always
      -- filtered; this side never did.
      LEFT JOIN care_teams ct ON ct.care_recipient_id = cs.care_recipient_id AND ct.billing_user_id IS NOT NULL
      LEFT JOIN users bill ON ct.billing_user_id = bill.id
      WHERE cs.id = ?
    `).get(sessionId);

    if (!session) return { error: "Session not found" };

    // ─── v1.127.4 — a VOIDED hold is not a hold ───
    //
    // Nov 14, Tina's visit with Betty. She arrived late; the no-show sweep cancelled the visit
    // and voided the card hold (payment_status 'voided') but left stripe_payment_intent_id
    // pointing at the dead PaymentIntent. Pete restored the visit from Admin. At the door,
    // check-in found no live hold and asked for one, and this function answered "Already
    // authorized" because the id was still there — so check-in refused, and the family was
    // told their card was the problem. The card was fine; the hold had been cancelled by us.
    //
    // A voided, never-captured hold is cleared here and a fresh one placed. The idempotency
    // key for that new hold carries the void's timestamp: within Stripe's 24-hour key memory,
    // the same session + amount + card + attempt would otherwise replay the CANCELLED intent.
    let reholdAfterVoid = "";
    if (session.stripe_payment_intent_id && session.payment_status === "voided" && !session.payment_captured_at) {
      reholdAfterVoid = `_rv${session.payment_voided_at ? new Date(session.payment_voided_at).getTime() : Date.now()}`;
      await db.prepare(`
        UPDATE care_sessions SET stripe_payment_intent_id = NULL, payment_status = NULL,
          payment_voided_at = NULL, authorized_amount = NULL
         WHERE id = ? AND payment_status = 'voided' AND payment_captured_at IS NULL
      `).run(sessionId);
      session.stripe_payment_intent_id = null;
    }
    if (session.stripe_payment_intent_id) return { error: "Already authorized" };

    // v1.105.124 — charge whoever actually pays. `processOverduePayments` has always
    // preferred the care team's billing contact over the session's family_user_id;
    // this gate read family_user_id alone, so a team whose billing contact holds the
    // card could fail pre-authorization and then be charged successfully hours later
    // by auto-pay. Two money paths disagreeing about who the payer is.
    const payerCustomerId = session.billing_stripe_customer_id || session.stripe_customer_id;
    if (!payerCustomerId) return { error: "no_payment_method", payerUserId: session.billing_user_id || session.family_user_id };

    if (!session.stripe_account_id || !session.stripe_onboard_complete) return { error: "Caregiver Stripe not set up" };

    // v1.105.124 — ask the resolver, not the column.
    //
    // `cp.identity_verified` is written by exactly one flow: Stripe Identity. Julia
    // verified through the selfie + document path, which writes `verified_documents`
    // and never touches that column, so this gate saw an unverified caregiver, no
    // PaymentIntent was ever created, and at check-out there was nothing to capture —
    // "Session payment capture failed: No payment authorization found".
    //
    // v1.105.64 built this resolver to end exactly that class of disagreement, but only
    // the onboarding gate and the admin panel were moved onto it. The money gate was
    // missed, and the comment at the top of identity.js said of the Stripe column
    // "Nothing gates on it" — which is how it stayed missed.
    const identityOk = await caregiverIdentityVerified(db, session.caregiver_user_id, session.caregiver_id);
    if (!identityOk) return { error: "Caregiver identity not verified" };

    // ─── v1.107.0 — hold what the family was QUOTED, with the fee ON TOP ───
    //
    // Two things were wrong here, and a real visit hit both (Sep 14: Tina, $22 × 8h).
    //
    //  1. The amount. This recomputed the price from the caregiver's PROFILE rates
    //     (rate_daytime / hourly_rate) unless an offer had set agreed_rate. A booking made at a
    //     family's proposed rate stores that price in estimated_cost and proposed_rate, never
    //     agreed_rate — so the hold was priced at $24/h while the family had been quoted, and the
    //     caregiver told, $22/h. estimated_cost is the number both of them were shown
    //     (GET /api/sessions: caregiver_payout = estimated_cost, family_total = + fee), and it is
    //     what check-out and release capture against. The hold now uses it.
    //
    //  2. The fee. This took the platform fee OUT of the held amount, while auto-pay and
    //     checkout add it on top. Pete's rule: the caregiver is paid rate × time, the family
    //     pays that plus the fee, and Stripe's cost comes out of the fee. Stripe also does not
    //     prorate a hold-time fee, so captureSessionPay() now sets it at capture.
    //
    // Result on Sep 14: held $192 (fee $38.40 inside), captured $176, Tina received $137.60.
    // Under the rule: Tina $176, InPlace $35.20, Sara $211.20.
    const durationHours = session.duration_hours || 2;
    let totalCents, caregiverCents;
    const quotedCents = Math.round((parseFloat(session.estimated_cost) || 0) * 100);

    if (quotedCents > 0) {
      caregiverCents = quotedCents;
    } else if (session.agreed_rate) {
      caregiverCents = Math.round(session.agreed_rate * durationHours * 100)
        + Math.round((session.short_notice_surcharge || 0) * 100);
    } else {
      const costResult = calculateSessionCost(session.scheduled_time, null, {
        daytime: session.rate_daytime || session.hourly_rate || 28,
        nighttime: session.rate_nighttime || session.hourly_rate || 28,
        overnight: session.rate_overnight || session.hourly_rate || 28,
        base: session.hourly_rate || 28,
      }, {
        scheduledDate: session.scheduled_date,
        durationHours,
        shortNotice: (session.short_notice_surcharge || 0) > 0,
      });
      caregiverCents = Math.round(costResult.total * 100);
    }

    // v1.109.0 — the rush surcharge is its own pot, split 80/20 (Pete, 9/18), so the fee is
    // charged on the base pay and the caregiver keeps four fifths of the surcharge. Without a
    // surcharge this is the same arithmetic as before.
    const { priceVisit } = require("../utils/pricing");
    const { getPlatformFeePercent } = require("../utils/platformFee");
    const surchargeCents = Math.min(
      Math.max(0, Math.round((parseFloat(session.short_notice_surcharge) || 0) * 100)),
      caregiverCents,
    );
    // v1.111.0 — the family's percent (special rate or default), locked once the hold lands.
    const holdFeePercent = await getPlatformFeePercent(db, { sessionId });
    const price = priceVisit({
      baseCents: caregiverCents - surchargeCents,
      surchargeCents,
      feePercent: holdFeePercent,
    });
    const platformFeeCents = price.platformFeeCents;
    totalCents = price.familyTotalCents;
    // v1.126.3 — room on the same hold for a full cap of mileage, when the family pays mileage.
    // Captured only as far as it is used; Stripe releases the rest.
    let mileageReserveCents = 0;
    try { mileageReserveCents = await require("../utils/mileage").holdReserveCents(db, session.care_recipient_id); }
    catch (e) { captureException(e, { where: "accountability: mileage hold reserve", sessionId }); }
    totalCents += mileageReserveCents;

    // ─── v1.106.11 — actually name the payment method ───
    //
    // This passed `payment_method: undefined` with the comment "will use customer's default".
    // Stripe does not do that: a PaymentIntent with `confirm: true, off_session: true` and no
    // payment_method is rejected outright, and the rejection was being forwarded to Pete's
    // phone verbatim, once a minute, for the whole 25-hour window before the shift.
    //
    // Same resolver auto-pay uses, so the hold and the charge can no longer disagree about
    // which card is being used.
    // v1.173.1 — a hold is card-only (Stripe cannot hold a bank account); see resolveHoldMethod.
    pm = await resolveHoldMethod(stripe, payerCustomerId);
    if (!pm) return { error: "no_payment_method", payerUserId: session.billing_user_id || session.family_user_id };

    // v1.174.0 — the hold must cover what the CARD would be charged: if the bank payment
    // bounces (or there is no bank) a credit card also pays the card fee, so hold that too.
    // Released in full when the bank pays.
    const holdCardFeeCents = isCreditCard(pm.raw) ? visitCardFeeCents(totalCents) : 0;
    totalCents += holdCardFeeCents;

    // ─── v1.117.0 — a declined card is retried on purpose, not every minute ───
    // See utils/holdDecline.js. The same card that was declined waits AUTO_RETRY_MS between
    // automatic tries; a person tapping "Try the card again" goes now (once a minute); a
    // different card always goes.
    const blocked = holdDecline.retryBlock(session, pm.id, { manual: !!opts.manual });
    if (blocked === "wait") return { error: "hold_retry_waiting", waiting: true };
    if (blocked === "too_soon") {
      return { error: "We just tried that card. Give it a minute, then try again.", tooSoon: true };
    }
    const holdAttempt = Number(session.hold_attempts) || 0;
    await db.prepare("UPDATE care_sessions SET hold_last_attempt_at = NOW() WHERE id = ?").run(sessionId);

    // Create PaymentIntent with manual capture (authorize only, don't charge yet)
    const paymentIntent = await stripe.paymentIntents.create({
      amount: totalCents,
      currency: "usd",
      customer: payerCustomerId,
      payment_method: pm.id,
      payment_method_types: [pm.type],
      capture_method: "manual",
      application_fee_amount: platformFeeCents,
      transfer_data: {
        destination: session.stripe_account_id,
      },
      metadata: {
        inplace_session_id: sessionId,
        inplace_family_user_id: session.family_user_id,
        inplace_caregiver_id: session.caregiver_id,
        type: "session_authorization",
      },
      description: `Care session — ${session.recipient_name || "Care Recipient"} on ${session.scheduled_date} (${durationHours}h)`,
      confirm: true,
      off_session: true,
    }, {
      // v1.105.66 — this is an authorization hold on a family's card, placed by a poller.
      // Duplicate holds tie up real money in someone's account even though only one is ever
      // captured. Keyed on the session and the authorized amount.
      //
      // v1.106.11 — and on the payment method, because an idempotency key must change when
      // the REQUEST changes. It did not, and that is how the payment_method bug above became
      // unrecoverable: the broken attempts (no payment_method) burned this key, Stripe
      // remembers keys for 24 hours, and every corrected retry then failed with
      //
      //   "Keys for idempotent requests can only be used with the same parameters they were
      //    first used with."
      //
      // So fixing the first bug was not enough to fund the shift — the fix could not get past
      // the cached failure. Including pm.id keeps the guarantee that matters (one hold per
      // session, amount and card) while letting a genuinely different request through, and
      // makes a stuck session heal itself on the next tick instead of needing 24 hours.
      //
      // v1.117.0 — and on the attempt number, which only a DECLINE advances (see the catch
      // below). Stripe replays a cached decline for 24 hours, so without it no retry — not the
      // poller's, not a person's after moving money in — could reach the bank until the next
      // day. A timeout leaves the number alone, so an attempt that did land is replayed.
      idempotencyKey: `inplace_authhold_${sessionId}_${totalCents}_${pm.id}_a${holdAttempt}${reholdAfterVoid}`,
    });

    // Store authorization on session
    await db.prepare(`
      UPDATE care_sessions SET
        stripe_payment_intent_id = ?,
        payment_authorized_at = NOW(),
        authorized_amount = ?,
        payment_status = 'authorized',
        hold_failed_at = NULL, hold_failure_code = NULL, hold_failure_card = NULL, hold_failed_pm = NULL
      WHERE id = ?
    `).run(paymentIntent.id, totalCents, sessionId);
    // v1.111.0 — the capture at check-out must use the percent this hold was priced at.
    await lockSessionFeePercent(db, sessionId, holdFeePercent);

    await require("../utils/ledger").record(db, {
      sessionId, careRecipientId: session.care_recipient_id, kind: "authorization", status: "held",
      familyUserId: session.billing_user_id || session.family_user_id, caregiverId: session.caregiver_id,
      familyCents: totalCents, caregiverCents: price.caregiverCents, platformCents: platformFeeCents,
      stripePaymentIntent: paymentIntent.id,
      breakdown: {
        quotedFor: "the booking", hours: durationHours,
        hourlyCents: durationHours ? Math.round(price.baseCents / durationHours) : null,
        baseCents: price.baseCents, surchargeCents: price.surchargeCents,
        surchargeToCaregiverCents: price.surchargeToCaregiverCents,
        surchargeToPlatformCents: price.surchargeToPlatformCents,
        platformFeeCents, feePercent: price.feePercent, authorizedCents: totalCents,
        ...(mileageReserveCents ? { mileageReserveCents } : {}),
        ...(holdCardFeeCents ? { cardFeeReserveCents: holdCardFeeCents } : {}),
      },
    });

    console.log(`[accountability] Authorized $${(totalCents / 100).toFixed(2)} for session ${sessionId.slice(0, 8)} on ${describePaymentMethod(pm)} (PI: ${paymentIntent.id})`);
    return { success: true, paymentIntentId: paymentIntent.id, amount: totalCents, card: holdDecline.cardLabel(pm) };

  } catch (err) {
    console.error(`[accountability] Auth failed for session ${sessionId.slice(0, 8)}:`, err.message);
    // v1.117.0 — the bank said no. Record which card and why, and advance the attempt number so
    // the next try is a real one. Anything else (timeout, Stripe 5xx) keeps the old key.
    if (holdDecline.isDecline(err)) {
      const code = holdDecline.declineCode(err);
      const card = holdDecline.cardLabel(pm);
      try {
        const db = await getDb();
        await db.prepare(`
          UPDATE care_sessions SET
            hold_attempts = COALESCE(hold_attempts, 0) + 1,
            hold_failed_at = NOW(), hold_failure_code = ?, hold_failure_card = ?, hold_failed_pm = ?
          WHERE id = ?
        `).run(code, card, pm ? pm.id : null, sessionId);
      } catch (e) { captureException(e, { where: "accountability: record hold decline", sessionId }); }
      return { error: holdDecline.declineSentence({ card, code }), declined: true, code, card };
    }
    return { error: err.message };
  }
}

/**
 * v1.107.0 — settle a finished visit so the caregiver receives exactly `caregiverCents`.
 *
 * Used by check-out and release (utils/sessionCapture). The family pays caregiverCents plus
 * the platform fee (utils/pricing). The fee is set AT CAPTURE — Stripe allows
 * application_fee_amount on capture — because the hold-time fee was fixed against the full
 * booking and Stripe does not prorate it: a shorter visit used to lose the whole fee out of a
 * smaller capture, and the caregiver absorbed the difference.
 *
 * If the hold is smaller than what is owed (overtime, or a hold placed before v1.107.0 that
 * did not include the fee), the rest is charged as a second PaymentIntent on the same card:
 * the caregiver's share of it (if any) is transferred to her, and the remainder is the fee.
 * A failed remainder never un-pays the capture; it is reported loudly instead.
 *
 * Returns { success, captured, remainder? } or { error }.
 */
async function captureSessionPay(sessionId, billedCents, settlement = {}, opts = {}) {
  {
    const dbGuard = await getDb();
    if (await isDemoSession(dbGuard, sessionId)) {
      console.warn(`[accountability] BLOCKED capture for demo session ${String(sessionId).slice(0, 8)} — Dev Rule #7`);
      return { error: "demo_session_blocked" };
    }
  }
  try {
    const db = await getDb();
    const stripe = getStripe();

    const session = await db.prepare(`
      SELECT cs.stripe_payment_intent_id, cs.authorized_amount, cs.short_notice_surcharge,
             cs.bank_payment_status, cs.scheduled_date, cs.duration_hours,
             cp.stripe_account_id,
             fam.stripe_customer_id, fam.visit_pay_preference AS family_pay_preference,
             bill.stripe_customer_id AS billing_stripe_customer_id,
             bill.visit_pay_preference AS billing_pay_preference, bill.id AS billing_user_id
        FROM care_sessions cs
        LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
        LEFT JOIN users fam ON cs.family_user_id = fam.id
        LEFT JOIN users bill ON bill.id = (
          SELECT ct.billing_user_id FROM care_teams ct
           WHERE ct.care_recipient_id = cs.care_recipient_id AND ct.billing_user_id IS NOT NULL
           ORDER BY ct.billing_user_id LIMIT 1)
       WHERE cs.id = ?
    `).get(sessionId);
    if (!session?.stripe_payment_intent_id) return { error: "No payment authorization found" };
    const payerCustomerId = session.billing_stripe_customer_id || session.stripe_customer_id;
    const payerPreference = session.billing_user_id ? session.billing_pay_preference : session.family_pay_preference;

    // v1.109.0 — `billedCents` is what the visit came to for the caregiver's side, surcharge
    // included (estimated_cost, adjusted at check-out). The surcharge is separated back out
    // here so its 80/20 split can be applied; with no surcharge this is what it always was.
    const { priceVisit } = require("../utils/pricing");
    const { getPlatformFeePercent } = require("../utils/platformFee");
    const surchargeCents = Math.min(
      Math.max(0, Math.round(Number(settlement.surchargeCents != null
        ? settlement.surchargeCents
        : (parseFloat(session.short_notice_surcharge) || 0) * 100))),
      Math.max(0, Math.round(billedCents)),
    );
    const price = priceVisit({
      baseCents: Math.round(billedCents) - surchargeCents,
      surchargeCents,
      // v1.111.0 — the percent locked when the hold was placed (special rate or default).
      feePercent: await getPlatformFeePercent(db, { sessionId }),
    });
    // v1.126.3 — the visit's mileage rides on this capture (Pete: "same charge, just broken
    // out"): all of it to the caregiver, the card percentage on it to cover Stripe.
    const mileageMod = require("../utils/mileage");
    let mil = { cents: 0, feeCents: 0 };
    try { mil = await mileageMod.owedForCapture(db, sessionId); }
    catch (e) { captureException(e, { where: "accountability: mileage for capture", sessionId }); }
    // ─── v1.174.0 — the bank pays the visit; the card hold is the backup ───
    //
    // Pete, 12/3: "bank payments as the default ... require a credit card for authorization
    // that holds in case the bank account bounces. Stays per visit." And: "as soon as there's
    // a bank account linked, it's default payment ... unless specifically authorized by that
    // person" — so the only way off the bank is the payer's own visit_pay_preference = 'card'.
    // A bank that already bounced on this visit is never tried again for it (forceCard).
    if (!opts.forceCard && payerPreference !== "card" && session.bank_payment_status !== "failed" && payerCustomerId) {
      let bank = null;
      try { bank = await resolveBankMethod(stripe, payerCustomerId); }
      catch (e) { captureException(e, { where: "accountability: bank lookup", sessionId }); }
      if (bank) {
        const viaBank = await settleVisitByBank(db, stripe, sessionId, session, {
          bank, payerCustomerId, price, mil, billedCents, settlement,
        });
        if (viaBank.success) return viaBank;
        // The bank refused outright (not a later bounce): nothing moved, so the card hold
        // settles the visit now, exactly as it did before this release.
        console.warn(`[accountability] Bank payment not possible for ${sessionId.slice(0, 8)} (${viaBank.error}); settling on the card hold`);
      }
    }

    // ─── Card settlement (no bank, the payer chose card, or the bank bounced) ───
    // v1.174.0 — a CREDIT card also pays the card fee (Pete, 12/3), on the visit's whole total.
    let holdPi = null;
    try { holdPi = await stripe.paymentIntents.retrieve(session.stripe_payment_intent_id, { expand: ["payment_method"] }); }
    catch (e) { captureException(e, { where: "accountability: read hold before capture", sessionId }); }
    const holdPm = holdPi && typeof holdPi.payment_method === "object" ? holdPi.payment_method : null;
    const cardFeeCents = isCreditCard(holdPm)
      ? visitCardFeeCents(price.familyTotalCents + mil.cents + mil.feeCents)
      : 0;
    // A hold that is gone (expired after 7 days, or cancelled) cannot be captured: the whole
    // amount is charged to the same card as a fresh payment instead.
    // An expired authorization is "canceled" at Stripe; anything else goes through the capture.
    const holdLive = !holdPi || holdPi.status !== "canceled";
    const plan = planCapture({
      caregiverCents: price.caregiverCents + mil.cents,
      platformFeeCents: price.platformFeeCents + mil.feeCents + cardFeeCents,
      authorizedCents: holdLive ? session.authorized_amount : 0,
    });
    if (plan.captureCents <= 0 && plan.remainderCents <= 0) return { error: "Nothing to capture" };
    if (plan.captureCents <= 0) {
      const fresh = await chargeRemainder(stripe, sessionId, session, plan);
      if (!fresh || !fresh.charged) return { error: (fresh && (fresh.error || fresh.skipped)) || "Card charge failed" };
      await db.prepare("UPDATE care_sessions SET payment_captured_at = NOW(), payment_status = 'paid', stripe_payment_intent_id = ? WHERE id = ?")
        .run(fresh.id, sessionId);
      const partiesF = await require("../utils/ledger").partiesFor(db, sessionId);
      await require("../utils/ledger").record(db, {
        sessionId, ...partiesF, kind: "remainder",
        familyCents: plan.remainderCents, caregiverCents: plan.remainderToCaregiver,
        platformCents: plan.remainderCents - plan.remainderToCaregiver - cardFeeCents - mil.feeCents,
        cardFeeCents: cardFeeCents + mil.feeCents, stripePaymentIntent: fresh.id,
        breakdown: { why: "the card hold had lapsed, so the card was charged directly",
          baseCents: price.baseCents, platformFeeCents: price.platformFeeCents, feePercent: price.feePercent,
          caregiverCents: price.caregiverCents, cardFeeCents, familyTotalCents: plan.remainderCents },
      });
      return { success: true, captured: plan.remainderCents, plan, card: true, cardFeeCents, cardLabel: cardLabelOf(holdPm) };
    }

    let captured;
    try {
      captured = await stripe.paymentIntents.capture(
        session.stripe_payment_intent_id,
        { amount_to_capture: plan.captureCents, application_fee_amount: plan.captureFeeCents },
        { idempotencyKey: `inplace_capture_${sessionId}_${plan.captureCents}_${plan.captureFeeCents}` }
      );
    } catch (capErr) {
      // v1.107.1 — a timeout can arrive AFTER Stripe captured. Treating that as a failure sent the
      // visit to the auto-pay sweep, which charged the card again. Ask before believing it.
      let pi = null;
      try { pi = await stripe.paymentIntents.retrieve(session.stripe_payment_intent_id); } catch { /* fall through */ }
      if (pi && pi.status === "succeeded") {
        captured = pi;
        captureException(capErr, { where: "accountability: capture errored but Stripe shows it captured", sessionId });
      } else {
        throw capErr;
      }
    }

    await db.prepare(`
      UPDATE care_sessions SET
        payment_captured_at = NOW(),
        payment_status = 'paid'
      WHERE id = ?
    `).run(sessionId);

    if (mil.cents > 0) {
      try { await mileageMod.markCapturedWithVisit(db, sessionId, session.stripe_payment_intent_id, mil.feeCents); }
      catch (e) { captureException(e, { where: "accountability: mark mileage captured", sessionId }); }
    }

    console.log(`[accountability] Captured $${(plan.captureCents / 100).toFixed(2)} (fee $${(plan.captureFeeCents / 100).toFixed(2)}) for session ${sessionId.slice(0, 8)}; caregiver owed $${(price.caregiverCents / 100).toFixed(2)}${mil.cents ? ` + $${(mil.cents / 100).toFixed(2)} mileage` : ""}`);

    const parties = await require("../utils/ledger").partiesFor(db, sessionId);
    const breakdown = {
      ...(settlement.breakdown || {}),
      hours: settlement.billedHours != null ? settlement.billedHours : (settlement.breakdown || {}).hours,
      baseCents: price.baseCents, surchargeCents: price.surchargeCents,
      surchargeToCaregiverCents: price.surchargeToCaregiverCents,
      surchargeToPlatformCents: price.surchargeToPlatformCents,
      platformFeeCents: price.platformFeeCents, feePercent: price.feePercent,
      caregiverCents: price.caregiverCents, familyTotalCents: price.familyTotalCents + mil.cents + mil.feeCents + cardFeeCents,
      ...(cardFeeCents ? { cardFeeCents } : {}),
      ...(mil.cents ? { mileageCents: mil.cents, mileageFeeCents: mil.feeCents, mileageMiles: mil.miles, mileageRateCents: mil.rateCents } : {}),
      authorizedCents: Math.round(session.authorized_amount || 0),
      capturedCents: plan.captureCents, remainderCents: plan.remainderCents,
    };
    await require("../utils/ledger").record(db, {
      sessionId, ...parties, kind: "capture",
      familyCents: plan.captureCents, caregiverCents: Math.min(price.caregiverCents + mil.cents, plan.captureCents),
      // The card percentage on mileage is pass-through to Stripe, not InPlace income.
      // v1.174.0 — the card fee on a credit-card visit is pass-through too.
      platformCents: Math.max(0, plan.captureFeeCents - Math.min(mil.feeCents + cardFeeCents, plan.captureFeeCents)),
      cardFeeCents: Math.min(mil.feeCents + cardFeeCents, plan.captureFeeCents),
      stripePaymentIntent: session.stripe_payment_intent_id,
      breakdown,
    });

    let remainder = null;
    if (plan.remainderCents > 0) {
      remainder = await chargeRemainder(stripe, sessionId, session, plan);
      if (remainder && remainder.charged) {
        await require("../utils/ledger").record(db, {
          sessionId, ...parties, kind: "remainder",
          familyCents: plan.remainderCents, caregiverCents: plan.remainderToCaregiver,
          platformCents: plan.remainderCents - plan.remainderToCaregiver,
          stripePaymentIntent: remainder.id,
          breakdown: { why: "the hold was smaller than the visit came to", ...breakdown },
        });
      }
    }
    return { success: true, captured: captured.amount_received, plan, remainder, card: true, cardFeeCents, cardLabel: cardLabelOf(holdPm) };
  } catch (err) {
    console.error(`[accountability] Capture failed for session ${sessionId.slice(0, 8)}:`, err.message);
    return { error: err.message };
  }
}

function cardLabelOf(pmRaw) {
  const c = pmRaw && pmRaw.card;
  if (!c) return "your card";
  const brand = c.brand ? c.brand.charAt(0).toUpperCase() + c.brand.slice(1) : "Card";
  return c.last4 ? `${brand} ending ${c.last4}` : brand;
}

/**
 * v1.174.0 — pay a finished visit from the payer's bank (ACH), keeping the card hold open as
 * the backup until the bank payment clears (webhook → onBankVisitPayment).
 *
 * The family pays caregiver + InPlace fee, no card fee. The caregiver's share goes to her the
 * same way as a card visit (destination charge), arriving when the ACH payment settles.
 * stripe_payment_intent_id moves to the bank charge so the Pay trail, tips and refunds follow
 * the money; the hold's id moves to card_hold_payment_intent_id.
 *
 * Returns { success, bank: true, ... } or { error } — an error means NOTHING moved and the
 * caller settles on the card exactly as before.
 */
async function settleVisitByBank(db, stripe, sessionId, session, { bank, payerCustomerId, price, mil, billedCents, settlement }) {
  const caregiverCents = price.caregiverCents + mil.cents;
  const appFeeCents = price.platformFeeCents + mil.feeCents;
  const totalCents = caregiverCents + appFeeCents;
  if (totalCents < 50) return { error: "below Stripe minimum" };
  if (!session.stripe_account_id) return { error: "caregiver has no Stripe account" };
  const holdPiId = session.stripe_payment_intent_id;

  let intent;
  try {
    intent = await stripe.paymentIntents.create({
      amount: totalCents,
      currency: "usd",
      customer: payerCustomerId,
      payment_method: bank.id,
      payment_method_types: ["us_bank_account"],
      confirm: true,
      off_session: true,
      application_fee_amount: appFeeCents,
      transfer_data: { destination: session.stripe_account_id },
      metadata: {
        inplace_session_id: sessionId,
        type: "session_bank_payment",
        inplace_card_hold_pi: holdPiId,
      },
      description: `Care session — ${session.scheduled_date || ""} (${session.duration_hours || ""}h), paid from bank`.trim(),
    }, { idempotencyKey: `inplace_bankpay_${sessionId}_${totalCents}_${bank.id}` });
  } catch (err) {
    captureException(err, { where: "accountability: bank visit payment", sessionId });
    return { error: err.message || "bank payment refused" };
  }
  if (!["processing", "succeeded"].includes(intent.status)) {
    // Not charged (e.g. the bank needs re-verification). Cancel it so it can never complete
    // later on top of the card capture the caller is about to make.
    try { await stripe.paymentIntents.cancel(intent.id); } catch (e) { captureException(e, { where: "accountability: cancel unusable bank PI", sessionId }); }
    return { error: `bank payment ${intent.status}` };
  }

  const bankStatus = intent.status === "succeeded" ? "succeeded" : "processing";
  await db.prepare(`
    UPDATE care_sessions SET
      card_hold_payment_intent_id = stripe_payment_intent_id,
      stripe_payment_intent_id = ?,
      payment_captured_at = NOW(),
      payment_status = 'paid',
      bank_payment_status = ?,
      bank_payment_failed_at = NULL,
      bank_settlement = ?
    WHERE id = ?
  `).run(intent.id, bankStatus, JSON.stringify({ billedCents, settlement: settlement || {} }), sessionId);

  if (mil.cents > 0) {
    try { await require("../utils/mileage").markCapturedWithVisit(db, sessionId, intent.id, mil.feeCents); }
    catch (e) { captureException(e, { where: "accountability: mark mileage paid by bank", sessionId }); }
  }

  const ledger = require("../utils/ledger");
  await ledger.record(db, {
    sessionId, ...(await ledger.partiesFor(db, sessionId)), kind: "capture",
    // 'processing' until the bank payment clears: the Pay drawer's totals count only
    // succeeded rows, which is the truth while ACH is in flight.
    status: bankStatus,
    familyCents: totalCents, caregiverCents, platformCents: price.platformFeeCents, cardFeeCents: mil.feeCents,
    stripePaymentIntent: intent.id,
    breakdown: {
      ...(settlement.breakdown || {}),
      hours: settlement.billedHours != null ? settlement.billedHours : (settlement.breakdown || {}).hours,
      baseCents: price.baseCents, surchargeCents: price.surchargeCents,
      surchargeToCaregiverCents: price.surchargeToCaregiverCents,
      surchargeToPlatformCents: price.surchargeToPlatformCents,
      platformFeeCents: price.platformFeeCents, feePercent: price.feePercent,
      caregiverCents: price.caregiverCents, familyTotalCents: totalCents,
      ...(mil.cents ? { mileageCents: mil.cents, mileageFeeCents: mil.feeCents, mileageMiles: mil.miles, mileageRateCents: mil.rateCents } : {}),
      paidBy: "bank", bankName: bank.brand, bankLast4: bank.last4, cardHoldKeptAsBackup: holdPiId,
    },
  });

  if (bankStatus === "succeeded") await releaseCardHold(stripe, sessionId, holdPiId);
  console.log(`[accountability] Visit ${sessionId.slice(0, 8)} paid from bank: $${(totalCents / 100).toFixed(2)} on ${describePaymentMethod(bank)} (PI: ${intent.id}); card hold ${holdPiId} kept until it clears`);
  return { success: true, bank: true, captured: totalCents, paymentIntentId: intent.id };
}

async function releaseCardHold(stripe, sessionId, holdPiId) {
  if (!holdPiId) return;
  try {
    const pi = await stripe.paymentIntents.retrieve(holdPiId);
    if (pi && pi.status === "requires_capture") {
      await stripe.paymentIntents.cancel(holdPiId, { cancellation_reason: "requested_by_customer" },
        { idempotencyKey: `inplace_release_hold_${holdPiId}` });
      console.log(`[accountability] Card hold ${holdPiId} released — the bank paid visit ${sessionId.slice(0, 8)}`);
    }
  } catch (e) {
    // A hold left open lapses on its own in 7 days; it is never captured once the bank paid.
    captureException(e, { where: "accountability: release card hold after bank paid", sessionId, holdPiId });
  }
}

/**
 * v1.174.0 — the bank payment for a visit cleared or bounced (Stripe webhook).
 *   cleared → mark it, release the card hold.
 *   bounced → move the visit back onto its card hold and settle there (credit card fee
 *             included — Pete, 12/3), then tell the payer. A card that fails too leaves the
 *             visit 'pending' for the auto-pay sweep, which will not retry this bank.
 */
async function onBankVisitPayment(intent, outcome) {
  const sessionId = intent && intent.metadata && intent.metadata.inplace_session_id;
  if (!sessionId) return { skipped: "no session" };
  const db = await getDb();
  const stripe = getStripe();
  const row = await db.prepare(`
    SELECT cs.id, cs.card_hold_payment_intent_id, cs.bank_payment_status, cs.bank_settlement,
           cs.scheduled_date, cs.family_user_id,
           (SELECT ct.billing_user_id FROM care_teams ct
             WHERE ct.care_recipient_id = cs.care_recipient_id AND ct.billing_user_id IS NOT NULL LIMIT 1) AS billing_user_id
      FROM care_sessions cs WHERE cs.id = ? AND cs.stripe_payment_intent_id = ?
  `).get(sessionId, intent.id);
  if (!row) return { skipped: "not this visit's current payment" };

  if (outcome === "succeeded") {
    if (row.bank_payment_status === "succeeded") return { skipped: "already" };
    await db.prepare("UPDATE care_sessions SET bank_payment_status = 'succeeded' WHERE id = ?").run(sessionId);
    await db.prepare("UPDATE ledger_entries SET status = 'succeeded' WHERE stripe_payment_intent = ? AND kind = 'capture'").run(intent.id);
    await releaseCardHold(stripe, sessionId, row.card_hold_payment_intent_id);
    return { cleared: true };
  }

  if (row.bank_payment_status === "failed") return { skipped: "already" };
  const moved = await db.prepare(`
    UPDATE care_sessions SET
      stripe_payment_intent_id = card_hold_payment_intent_id,
      payment_status = 'authorized', payment_captured_at = NULL,
      bank_payment_status = 'failed', bank_payment_failed_at = NOW()
    WHERE id = ? AND stripe_payment_intent_id = ?
  `).run(sessionId, intent.id);
  if (moved && moved.changes === 0) return { skipped: "raced" };
  await db.prepare("UPDATE ledger_entries SET status = 'failed' WHERE stripe_payment_intent = ? AND kind = 'capture'").run(intent.id);
  // Mileage rode on the bank charge; put it back so the card capture carries it.
  await db.prepare("UPDATE care_sessions SET mileage_status = 'owed' WHERE id = ? AND mileage_pi = ?").run(sessionId, intent.id);

  let saved = {};
  try { saved = JSON.parse(row.bank_settlement || "{}"); } catch { saved = {}; }
  const bankCents = intent.amount || 0;
  const r = row.card_hold_payment_intent_id
    ? await captureSessionPay(sessionId, saved.billedCents || 0, saved.settlement || {}, { forceCard: true })
    : { error: "no card hold on file" };
  const payer = row.billing_user_id || row.family_user_id;
  const why = (intent.last_payment_error && intent.last_payment_error.message) || "the bank returned it";
  if (r && r.success) {
    try {
      const { sendPushToUser } = require("./push");
      const charged = ((r.captured || 0) + ((r.remainder && r.remainder.charged && r.remainder.cents) || 0));
      sendPushToUser(payer, {
        title: "Bank payment returned",
        body: `Your bank returned the $${(bankCents / 100).toFixed(2)} payment for the ${row.scheduled_date} visit. We charged ${r.cardLabel || "your card"} $${(charged / 100).toFixed(2)} instead${r.cardFeeCents ? ` (includes the $${(r.cardFeeCents / 100).toFixed(2)} card fee)` : ""}.`,
        data: { type: "bank_payment_returned", sessionId, page: "account" },
      }, "bank_payment_returned").catch(() => {});
    } catch (e) { captureException(e, { where: "accountability: bank-returned notify", sessionId }); }
    captureException(new Error(`Bank payment returned for visit; card backup charged (${why})`), { where: "accountability: bank bounce", sessionId, level: "warning" });
    return { bounced: true, cardCharged: true };
  }
  await db.prepare("UPDATE care_sessions SET payment_status = 'pending' WHERE id = ? AND payment_status = 'authorized'").run(sessionId);
  captureException(new Error(`Bank payment returned AND card backup failed: ${r && r.error}`), { where: "accountability: bank bounce", sessionId });
  try {
    const { sendPushToUser } = require("./push");
    sendPushToUser(payer, {
      title: "Payment needed",
      body: `Your bank returned the payment for the ${row.scheduled_date} visit, and your card didn't go through either. Open the app to pay.`,
      data: { type: "payment_needed", sessionId, page: "home" },
    }, "payment_needed").catch(() => {});
  } catch (e) { captureException(e, { where: "accountability: bank+card failed notify", sessionId }); }
  return { bounced: true, cardCharged: false };
}

async function chargeRemainder(stripe, sessionId, session, plan) {
  // Stripe's minimum charge is $0.50. Below it the difference is left uncollected and said so.
  if (plan.remainderCents < 50) {
    if (plan.remainderToCaregiver > 0) {
      captureException(new Error(`Caregiver short ${plan.remainderToCaregiver}c, below Stripe minimum`), {
        where: "accountability: remainder", sessionId,
      });
    }
    return { skipped: "below_minimum", cents: plan.remainderCents };
  }
  try {
    const pi = await stripe.paymentIntents.retrieve(session.stripe_payment_intent_id);
    const args = {
      amount: plan.remainderCents,
      currency: "usd",
      customer: pi.customer,
      payment_method: pi.payment_method,
      confirm: true,
      off_session: true,
      metadata: {
        inplace_session_id: sessionId,
        type: "session_remainder",
        caregiver_cents: String(plan.remainderToCaregiver),
      },
      description: `Care session balance (${sessionId.slice(0, 8)})`,
    };
    if (plan.remainderToCaregiver > 0) {
      if (!session.stripe_account_id) throw new Error("caregiver has no Stripe account for the balance");
      args.transfer_data = { destination: session.stripe_account_id };
      args.application_fee_amount = plan.remainderCents - plan.remainderToCaregiver;
    }
    const intent = await stripe.paymentIntents.create(args, {
      idempotencyKey: `inplace_remainder_${sessionId}_${plan.remainderCents}_${plan.remainderToCaregiver}`,
    });
    console.log(`[accountability] Remainder $${(plan.remainderCents / 100).toFixed(2)} charged for session ${sessionId.slice(0, 8)} (PI: ${intent.id})`);
    return { charged: true, id: intent.id, cents: plan.remainderCents };
  } catch (err) {
    // The capture above stands. This is money still owed — to the caregiver if
    // remainderToCaregiver > 0, otherwise to InPlace — and a human has to see it.
    console.error(`[accountability] Remainder charge failed for ${sessionId.slice(0, 8)}:`, err.message);
    captureException(new Error(`Session remainder charge failed: ${err.message}`), {
      where: "accountability: remainder", sessionId,
      remainderCents: plan.remainderCents, caregiverShortCents: plan.remainderToCaregiver,
    });
    return { charged: false, error: err.message, cents: plan.remainderCents };
  }
}

/**
 * v1.108.1 — charge a tip on a visit that is already paid, to the card that paid it. The
 * caregiver receives the whole tip; the application fee is only the card-fee gross-up.
 * Returns { charged, id, totalCents, feeCents } or { error }.
 */
async function chargeTip(sessionId, tipCents) {
  const db = await getDb();
  if (await isDemoSession(db, sessionId)) return { error: "demo_session_blocked" };
  const { tipWithCardFee } = require("../utils/pricing");
  const q = tipWithCardFee(tipCents);
  if (q.totalCents < 50) return { error: "Tip is too small" };
  try {
    const stripe = getStripe();
    const s = await db.prepare(`
      SELECT cs.stripe_payment_intent_id, cs.card_hold_payment_intent_id, cp.stripe_account_id
        FROM care_sessions cs LEFT JOIN caregiver_profiles cp ON cp.id = cs.caregiver_id
       WHERE cs.id = ?
    `).get(sessionId);
    if (!s || !s.stripe_payment_intent_id) return { error: "No card on file for this visit" };
    if (!s.stripe_account_id) return { error: "The caregiver can't receive payments yet" };
    // v1.174.0 — a bank-paid visit keeps its card on the hold's PaymentIntent. A tip is a card
    // charge (the family covers the card fee on it, and it must settle now, not in 3 days).
    const paid = await stripe.paymentIntents.retrieve(s.card_hold_payment_intent_id || s.stripe_payment_intent_id);
    if (!paid || !paid.customer || !paid.payment_method) return { error: "No card on file for this visit" };
    const intent = await stripe.paymentIntents.create({
      amount: q.totalCents,
      currency: "usd",
      customer: paid.customer,
      payment_method: paid.payment_method,
      confirm: true,
      off_session: true,
      application_fee_amount: q.feeCents,
      transfer_data: { destination: s.stripe_account_id },
      metadata: { inplace_session_id: sessionId, type: "session_tip", tip_cents: String(q.tipCents) },
      description: `Tip for care session (${String(sessionId).slice(0, 8)})`,
    }, { idempotencyKey: `inplace_tip_${sessionId}_${q.tipCents}` });
    if (intent.status !== "succeeded") return { error: "Your card needs attention before this tip can go through" };
    const ledger = require("../utils/ledger");
    await ledger.record(db, {
      sessionId, ...(await ledger.partiesFor(db, sessionId)), kind: "tip",
      familyCents: q.totalCents, caregiverCents: q.tipCents, platformCents: 0,
      cardFeeCents: q.feeCents, stripePaymentIntent: intent.id,
      breakdown: { tipCents: q.tipCents, cardFeeCents: q.feeCents, feePercent: 0,
        note: "the caregiver receives the whole tip; the family covers the card fee" },
    });
    return { charged: true, id: intent.id, totalCents: q.totalCents, feeCents: q.feeCents };
  } catch (err) {
    captureException(err, { where: "accountability: tip charge", sessionId });
    return { error: err && err.code === "authentication_required"
      ? "Your bank asked to confirm this charge. Please update your card and try again."
      : "The tip couldn't be charged. Please try again." };
  }
}

/**
 * Capture (charge) an authorized payment — called after caregiver checks out.
 * Can capture a partial amount if session was shortened.
 */
async function captureSessionPayment(sessionId, captureAmountCents = null) {
  {
    const dbGuard = await getDb();
    if (await isDemoSession(dbGuard, sessionId)) {
      console.warn(`[accountability] BLOCKED capture for demo session ${String(sessionId).slice(0, 8)} — Dev Rule #7`);
      return { error: "demo_session_blocked" };
    }
  }
  try {
    const db = await getDb();
    const stripe = getStripe();

    const session = await db.prepare(
      "SELECT stripe_payment_intent_id, authorized_amount FROM care_sessions WHERE id = ?"
    ).get(sessionId);

    if (!session?.stripe_payment_intent_id) return { error: "No payment authorization found" };

    const captureParams = {};
    if (captureAmountCents !== null && captureAmountCents < session.authorized_amount) {
      captureParams.amount_to_capture = captureAmountCents;
    }

    const captured = await stripe.paymentIntents.capture(
      session.stripe_payment_intent_id,
      captureParams
    );

    await db.prepare(`
      UPDATE care_sessions SET
        payment_captured_at = NOW(),
        payment_status = 'paid'
      WHERE id = ?
    `).run(sessionId);

    // v1.109.0 — the cancel fee is money that moved and had no record of its own.
    //
    // v1.116.3 — and it was recorded as 100% InPlace's. It never was: the hold carries the
    // caregiver as its destination and InPlace's fee as application_fee_amount (set at
    // authorization), so Stripe paid the caregiver her share and InPlace kept only its fee —
    // which is what the agreements promise ("Caregiver receives the same share they would have
    // had the visit happened, net of the Platform Fee"). The row said caregiver $0 / InPlace
    // all of it, so Tina's three Oct 12–14 cancellations showed $0 to her and put $528 of her
    // pay into InPlace's income. Record what Stripe actually did.
    const ledger = require("../utils/ledger");
    const cents = Math.round(captureAmountCents || session.authorized_amount || 0);
    let feeCents = Number.isFinite(Number(captured && captured.application_fee_amount)) && captured.application_fee_amount != null
      ? Math.round(Number(captured.application_fee_amount)) : null;
    if (feeCents == null) {
      try {
        const pi = await stripe.paymentIntents.retrieve(session.stripe_payment_intent_id);
        if (pi && pi.application_fee_amount != null) feeCents = Math.round(Number(pi.application_fee_amount));
      } catch (e) { captureException(e, { where: "accountability: cancel-fee split lookup", sessionId }); }
    }
    const splitKnown = feeCents != null;
    const platformCents = splitKnown ? Math.min(feeCents, cents) : cents;
    await ledger.record(db, {
      sessionId, ...(await ledger.partiesFor(db, sessionId)), kind: "cancel_fee",
      familyCents: cents, caregiverCents: cents - platformCents, platformCents,
      stripePaymentIntent: session.stripe_payment_intent_id,
      breakdown: { cancelFeeCents: cents, authorizedCents: Math.round(session.authorized_amount || 0),
        platformFeeCents: platformCents, caregiverCents: cents - platformCents,
        ...(splitKnown ? {} : { split: "unknown — Stripe did not report the application fee" }) },
    });

    console.log(`[accountability] Captured $${((captureAmountCents || session.authorized_amount) / 100).toFixed(2)} for session ${sessionId.slice(0, 8)}`);
    return { success: true, captured: captured.amount_received };

  } catch (err) {
    console.error(`[accountability] Capture failed for session ${sessionId.slice(0, 8)}:`, err.message);
    return { error: err.message };
  }
}

/**
 * Void (cancel) an authorized payment — called for no-shows, cancellations.
 */
async function voidSessionPayment(sessionId) {
  {
    const dbGuard = await getDb();
    if (await isDemoSession(dbGuard, sessionId)) {
      console.warn(`[accountability] BLOCKED void for demo session ${String(sessionId).slice(0, 8)} — Dev Rule #7`);
      return { error: "demo_session_blocked" };
    }
  }
  try {
    const db = await getDb();
    const stripe = getStripe();

    const session = await db.prepare(
      "SELECT stripe_payment_intent_id FROM care_sessions WHERE id = ?"
    ).get(sessionId);

    if (!session?.stripe_payment_intent_id) return { error: "No payment authorization found" };

    await stripe.paymentIntents.cancel(session.stripe_payment_intent_id);

    await db.prepare(`
      UPDATE care_sessions SET
        payment_voided_at = NOW(),
        payment_status = 'voided'
      WHERE id = ?
    `).run(sessionId);

    console.log(`[accountability] Voided payment for session ${sessionId.slice(0, 8)}`);
    return { success: true };

  } catch (err) {
    console.error(`[accountability] Void failed for session ${sessionId.slice(0, 8)}:`, err.message);
    return { error: err.message };
  }
}


// ═══════════════════════════════════════════════════════════════════
// 2. LATE CHECK-IN RESOLUTION
// ═══════════════════════════════════════════════════════════════════

// GET /api/accountability/late-check-in/:sessionId
// Returns late check-in info for a session (used by family dashboard)
router.get("/late-check-in/:sessionId", async (req, res) => {
  try {
    const db = await getDb();
    const session = await db.prepare(`
      SELECT cs.id, cs.late_check_in, cs.late_minutes, cs.late_resolution,
        cs.scheduled_date, cs.scheduled_time, cs.duration_hours,
        cs.family_user_id, cs.caregiver_id,
        u.first_name || ' ' || u.last_name AS caregiver_name
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u ON cp.user_id = u.id
      WHERE cs.id = ? AND (cs.family_user_id = ? OR cp.user_id = ?)
    `).get(req.params.sessionId, req.user.id, req.user.id);

    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json(session);
  } catch (err) {
    console.error("Late check-in info error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accountability/late-resolution/:sessionId
// Family chooses: extend session or keep original end time (truncate)
router.post("/late-resolution/:sessionId", requireRole("family"), async (req, res) => {
  try {
    const db = await getDb();
    const { resolution } = req.body; // 'extend' or 'truncate'

    if (!["extend", "truncate"].includes(resolution)) {
      return res.status(400).json({ error: "Resolution must be 'extend' or 'truncate'" });
    }

    const session = await db.prepare(`
      SELECT cs.*, cp.user_id AS caregiver_user_id,
        u.first_name AS cg_first
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u ON cp.user_id = u.id
      WHERE cs.id = ? AND cs.family_user_id = ?
    `).get(req.params.sessionId, req.user.id);

    if (!session) return res.status(404).json({ error: "Session not found" });
    if (!session.late_check_in) return res.status(400).json({ error: "Session is not flagged as late check-in" });
    if (session.late_resolution) return res.status(400).json({ error: "Resolution already chosen" });

    await db.prepare(`
      UPDATE care_sessions SET late_resolution = ?, late_resolution_at = NOW() WHERE id = ?
    `).run(resolution, req.params.sessionId);

    // Notify caregiver of the decision
    const emitToUser = req.app.get("emitToUser");
    if (emitToUser && session.caregiver_user_id) {
      const msg = resolution === "extend"
        ? `The family has agreed to extend your session by ${session.late_minutes} minutes.`
        : `The family chose to keep the original end time. Your session will end as originally scheduled.`;
      emitToUser(session.caregiver_user_id, "late_resolution", {
        sessionId: req.params.sessionId,
        resolution,
        lateMinutes: session.late_minutes,
        message: msg,
      });
    }

    // Push notification to caregiver
    try {
      const sendPush = req.app.get("sendPush");
      if (sendPush) {
        await sendPush(session.caregiver_user_id, {
          title: resolution === "extend" ? "Session Extended" : "Keep Original End Time",
          body: resolution === "extend"
            ? `Session extended by ${session.late_minutes} minutes.`
            : "The family chose to keep the original end time.",
          data: { type: "late_resolution", sessionId: req.params.sessionId },
        });
      }
    } catch (e) { captureException(e, { where: "accountability: push (late resolution)" }); }

    res.json({ success: true, resolution });
  } catch (err) {
    console.error("Late resolution error:", err);
    res.status(500).json({ error: "Server error" });
  }
});


// ═══════════════════════════════════════════════════════════════════
// 3. NO-SHOW HANDLING
// ═══════════════════════════════════════════════════════════════════

// POST /api/accountability/family-no-show/:sessionId
// Caregiver flags "nobody home" — starts 30-min wait timer
router.post("/family-no-show/:sessionId", async (req, res) => {
  try {
    const db = await getDb();
    const session = await db.prepare(`
      SELECT cs.*, cp.user_id AS caregiver_user_id
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      WHERE cs.id = ? AND cp.user_id = ?
    `).get(req.params.sessionId, req.user.id);

    if (!session) return res.status(404).json({ error: "Session not found or not your session" });
    if (session.status !== "in_progress") {
      return res.status(400).json({ error: "Must be checked in to flag family no-show" });
    }

    await db.prepare(`
      UPDATE care_sessions SET family_no_show = 1, family_no_show_flagged_at = NOW() WHERE id = ?
    `).run(req.params.sessionId);

    // Notify family
    const emitToUser = req.app.get("emitToUser");
    if (emitToUser) {
      emitToUser(session.family_user_id, "family_no_show", {
        sessionId: req.params.sessionId,
        message: "Your caregiver has arrived but nobody is home. They will wait 30 minutes.",
      });
    }

    // Push to family
    try {
      const sendPush = req.app.get("sendPush");
      if (sendPush) {
        await sendPush(session.family_user_id, {
          title: "Caregiver Arrived — Nobody Home",
          body: "Your caregiver has arrived but nobody is available. They will wait 30 minutes. Full charges may apply.",
          data: { type: "family_no_show", sessionId: req.params.sessionId },
        });
      }
    } catch (e) { captureException(e, { where: "accountability: push (family no-show)" }); }

    res.json({
      success: true,
      waitUntil: new Date(Date.now() + FAMILY_NO_SHOW_WAIT_MINUTES * 60000).toISOString(),
      message: `Wait 30 minutes, then you may check out for full pay.`,
    });
  } catch (err) {
    console.error("Family no-show error:", err);
    res.status(500).json({ error: "Server error" });
  }
});


// ═══════════════════════════════════════════════════════════════════
// 4. REVIEW GATING
// ═══════════════════════════════════════════════════════════════════

// GET /api/accountability/pending-reviews
// Returns sessions that need review OR need payment (reviewed but unpaid)
router.get("/pending-reviews", requireRole("family"), async (req, res) => {
  try {
    const db = await getDb();
    // Sessions needing review (not yet reviewed)
    // v1.58.29 — Also show to billing contact on the care team
    const needsReview = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.duration_hours,
        cs.caregiver_id, cs.status, cs.caregiver_no_show,
        cs.payment_due_at, cs.payment_status, cs.estimated_cost, cs.short_notice_surcharge,
        cs.service_type, cs.proposed_rate, cs.review_completed,
        cs.pending_tip_cents, cs.pending_tip_reason,
        (SELECT t.amount_cents FROM tips t WHERE t.session_id = cs.id AND COALESCE(t.status, 'paid') = 'paid' LIMIT 1) AS tip_sent_cents,
        u.first_name || ' ' || u.last_name AS caregiver_name,
        cr.first_name AS recipient_first_name,
        cs.review_reminded_at
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u ON cp.user_id = u.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      LEFT JOIN care_teams ct ON ct.care_recipient_id = cs.care_recipient_id
      WHERE (cs.family_user_id = ? OR ct.billing_user_id = ?)
        AND cs.review_required = 1
        AND cs.review_completed = 0
        AND (cs.status = 'completed' OR (cs.status = 'cancelled' AND cs.caregiver_no_show = 1))
      ORDER BY cs.scheduled_date DESC
    `).all(req.user.id, req.user.id);

    // v1.56.3 — Sessions reviewed but NOT paid (payment fell through)
    // v1.58.29 — Also show to billing contact on the care team
    const reviewedUnpaid = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.duration_hours,
        cs.caregiver_id, cs.status, cs.caregiver_no_show,
        cs.payment_due_at, cs.payment_status, cs.estimated_cost, cs.short_notice_surcharge,
        cs.service_type, cs.proposed_rate, cs.review_completed,
        cs.pending_tip_cents, cs.pending_tip_reason,
        u.first_name || ' ' || u.last_name AS caregiver_name,
        cr.first_name AS recipient_first_name,
        cs.review_reminded_at
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u ON cp.user_id = u.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      LEFT JOIN care_teams ct ON ct.care_recipient_id = cs.care_recipient_id
      WHERE (cs.family_user_id = ? OR ct.billing_user_id = ?)
        AND cs.review_completed = 1
        AND cs.status = 'completed'
        AND cs.estimated_cost > 0
        AND (cs.payment_status IS NULL OR cs.payment_status = 'pending')
        AND NOT EXISTS (
          SELECT 1 FROM payments p WHERE p.session_id = cs.id AND p.status = 'completed'
        )
      ORDER BY cs.scheduled_date DESC
    `).all(req.user.id, req.user.id);

    res.json({ pendingReviews: [...(needsReview || []), ...(reviewedUnpaid || [])] });
  } catch (err) {
    console.error("Pending reviews error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accountability/can-book/:caregiverId
// Check if family can book this caregiver (no outstanding reviews for them)
router.get("/can-book/:caregiverId", requireRole("family", "care_for"), async (req, res) => {
  try {
    const db = await getDb();
    // Only block rebooking for completed sessions — no-show reviews are optional (shown on dashboard but don't gate booking)
    const unreviewed = await db.prepare(`
      SELECT id FROM care_sessions
      WHERE family_user_id = ?
        AND caregiver_id = ?
        AND review_required = 1
        AND review_completed = 0
        AND status = 'completed'
      LIMIT 1
    `).get(req.user.id, req.params.caregiverId);

    res.json({
      canBook: !unreviewed,
      blockedByReview: !!unreviewed,
      sessionId: unreviewed?.id || null,
    });
  } catch (err) {
    console.error("Can-book check error:", err);
    res.status(500).json({ error: "Server error" });
  }
});


// ═══════════════════════════════════════════════════════════════════
// 5. SESSION DISPUTES
// ═══════════════════════════════════════════════════════════════════

// POST /api/accountability/dispute
// File a dispute for a session (available to both family and caregiver)
router.post("/dispute", async (req, res) => {
  try {
    const db = await getDb();
    const { sessionId, reason, description } = req.body;

    if (!sessionId || !reason) {
      return res.status(400).json({ error: "sessionId and reason are required" });
    }

    // Verify user is part of this session
    const session = await db.prepare(`
      SELECT cs.*, cp.user_id AS caregiver_user_id
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      WHERE cs.id = ?
    `).get(sessionId);

    if (!session) return res.status(404).json({ error: "Session not found" });

    const isFamily = session.family_user_id === req.user.id;
    const isCaregiver = session.caregiver_user_id === req.user.id;
    if (!isFamily && !isCaregiver) {
      return res.status(403).json({ error: "You are not part of this session" });
    }

    // Check for existing open dispute
    const existing = await db.prepare(
      "SELECT id FROM session_disputes WHERE session_id = ? AND filed_by = ? AND status = 'open'"
    ).get(sessionId, req.user.id);
    if (existing) return res.status(400).json({ error: "You already have an open dispute for this session" });

    const disputeId = uuid();
    await db.prepare(`
      INSERT INTO session_disputes (id, session_id, filed_by, filed_by_role, reason, description, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', NOW())
    `).run(disputeId, sessionId, req.user.id, isFamily ? "family" : "caregiver", reason, description || null);

    // Notify admins
    try {
      const notifyAdmins = req.app.get("notifyAdmins");
      if (notifyAdmins) {
        await notifyAdmins("dispute_filed", {
          title: "New Session Dispute",
          body: `${isFamily ? "Family" : "Caregiver"} filed a dispute: ${reason}`,
          data: { type: "dispute", disputeId, sessionId },
        });
      }
    } catch (e) { captureException(e, { where: "accountability: push (dispute filed)" }); }

    res.json({ success: true, disputeId });
  } catch (err) {
    console.error("Dispute error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accountability/disputes
// Get user's disputes
router.get("/disputes", async (req, res) => {
  try {
    const db = await getDb();
    const disputes = await db.prepare(`
      SELECT sd.*, cs.scheduled_date, cs.scheduled_time,
        CASE WHEN sd.filed_by_role = 'family'
          THEN (SELECT u.first_name || ' ' || u.last_name FROM caregiver_profiles cp2 JOIN users u ON cp2.user_id = u.id WHERE cp2.id = cs.caregiver_id)
          ELSE (SELECT u.first_name || ' ' || u.last_name FROM users u WHERE u.id = cs.family_user_id)
        END AS other_party_name
      FROM session_disputes sd
      JOIN care_sessions cs ON sd.session_id = cs.id
      WHERE sd.filed_by = ?
      ORDER BY sd.created_at DESC
    `).all(req.user.id);

    res.json({ disputes: disputes || [] });
  } catch (err) {
    console.error("Disputes list error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accountability/disputes/admin
// Admin: view all open disputes
router.get("/disputes/admin", requireRole("family"), async (req, res) => {
  try {
    if (!req.user.isAdmin) return res.status(403).json({ error: "Admin only" });
    const db = await getDb();
    const disputes = await db.prepare(`
      SELECT sd.*,
        cs.scheduled_date, cs.scheduled_time, cs.duration_hours,
        cs.family_user_id, cs.caregiver_id,
        fu.first_name || ' ' || fu.last_name AS family_name,
        cu.first_name || ' ' || cu.last_name AS caregiver_name
      FROM session_disputes sd
      JOIN care_sessions cs ON sd.session_id = cs.id
      LEFT JOIN users fu ON cs.family_user_id = fu.id
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users cu ON cp.user_id = cu.id
      ORDER BY
        CASE sd.status WHEN 'open' THEN 0 WHEN 'investigating' THEN 1 ELSE 2 END,
        sd.created_at DESC
    `).all();

    res.json({ disputes: disputes || [] });
  } catch (err) {
    console.error("Admin disputes error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// PUT /api/accountability/disputes/:id/resolve
// Admin resolves a dispute
router.put("/disputes/:id/resolve", requireRole("family"), async (req, res) => {
  try {
    if (!req.user.isAdmin) return res.status(403).json({ error: "Admin only" });
    const db = await getDb();
    const { status, adminNotes } = req.body; // 'resolved', 'dismissed', 'investigating'

    if (!["resolved", "dismissed", "investigating"].includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    await db.prepare(`
      UPDATE session_disputes SET
        status = ?, admin_notes = ?, resolved_by = ?,
        resolved_at = CASE WHEN ? IN ('resolved', 'dismissed') THEN NOW() ELSE resolved_at END
      WHERE id = ?
    `).run(status, adminNotes || null, req.user.id, status, req.params.id);

    res.json({ success: true });
  } catch (err) {
    console.error("Resolve dispute error:", err);
    res.status(500).json({ error: "Server error" });
  }
});


// ═══════════════════════════════════════════════════════════════════
// 6. POLLER FUNCTIONS — called from server.js setInterval
// ═══════════════════════════════════════════════════════════════════

/**
 * Check for sessions 24 hours out that need payment authorization.
 * Called every poll cycle from server.js.
 */

// ─── v1.105.20 — demo data must never reach Stripe (Dev Rule #7) ───
//
// pollPaymentAuthorizations already filters on users.is_demo. That guard is real, and it
// is also not enough, for two reasons found the hard way on 7/31:
//
//   1. It lives in ONE caller. captureSessionPayment and voidSessionPayment are invoked
//      directly from check-out, from the cancellation-fee poller, and from the caregiver
//      waive route. None of those pass through the poller's WHERE clause.
//   2. is_demo is a mutable column. The screenshot harness cleared it to hide the demo
//      persona bar, and the poller immediately began authorising seeded sessions. Nothing
//      reached Stripe only because the keys were blanked. A flag that another process can
//      turn off is not a safety boundary.
//
// So the check moves to the boundary itself: the functions that talk to Stripe refuse demo
// data, whoever calls them. The email-domain test is deliberate redundancy — @inplace.care
// is the seed's own domain, and unlike is_demo nothing in the app ever rewrites it.
const DEMO_EMAIL_DOMAIN = "@inplace.care";

async function isDemoSession(db, sessionId) {
  try {
    const row = await db.prepare(`
      SELECT fam.is_demo AS fam_demo, fam.email AS fam_email,
             cu.is_demo AS cg_demo, cu.email AS cg_email
      FROM care_sessions cs
      LEFT JOIN users fam ON cs.family_user_id = fam.id
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users cu ON cp.user_id = cu.id
      WHERE cs.id = ?
    `).get(sessionId);
    if (!row) return true; // unknown session: refuse. Fail toward not charging.
    const demoish = (isDemo, email) =>
      !!isDemo || String(email || "").toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
    return demoish(row.fam_demo, row.fam_email) || demoish(row.cg_demo, row.cg_email);
  } catch (e) {
    // A failed lookup must not become permission to charge a real card with fake data.
    console.error("[accountability] demo check failed, refusing Stripe call:", e.message);
    return true;
  }
}

async function pollPaymentAuthorizations() {
  try {
    const db = await getDb();

    // Find confirmed sessions ~24 hours from now that haven't been authorized yet
    // Window: 23h to 25h from now (so we don't miss any)
    // Include care recipient timezone for accurate timing
    const sessions = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.family_user_id,
        cs.notifications_sent,
        cr.timezone AS care_timezone,
        cr.first_name AS recipient_first_name,
        u2.first_name || ' ' || u2.last_name AS caregiver_name,
        u2.first_name AS caregiver_first,
        ct.billing_user_id,
        COALESCE(bill.first_name, u.first_name) AS payer_first_name
      FROM care_sessions cs
      JOIN users u ON cs.family_user_id = u.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users cu ON cp.user_id = cu.id
      LEFT JOIN users u2 ON cp.user_id = u2.id
      LEFT JOIN care_teams ct ON ct.care_recipient_id = cs.care_recipient_id AND ct.billing_user_id IS NOT NULL
      LEFT JOIN users bill ON ct.billing_user_id = bill.id
      WHERE cs.status = 'confirmed'
        AND cs.stripe_payment_intent_id IS NULL
        AND cs.payment_status IS NULL
        AND (u.is_demo IS NULL OR u.is_demo = 0)
        AND (cu.is_demo IS NULL OR cu.is_demo = 0)
        AND cs.scheduled_date IS NOT NULL
        AND cs.scheduled_time IS NOT NULL
    `).all();

    if (!sessions || sessions.length === 0) return;

    for (const s of sessions) {
      try {
        const tz = s.care_timezone || 'America/New_York';
        const now = getNowInZone(tz);
        const dateStr = s.scheduled_date.split('T')[0];
        const sessionStart = buildDateTimeInZone(dateStr, s.scheduled_time, tz);
        const hoursUntil = (sessionStart - now) / 3600000;

        const warnedAlready = (s.notifications_sent || "").includes("unfunded_warned");

        // Authorize if within 23-25 hour window (or if session is <24hrs out and not yet authorized)
        if (hoursUntil > 0 && hoursUntil <= 25) {
          console.log(`[accountability] Authorizing payment for session ${s.id.slice(0, 8)} (${hoursUntil.toFixed(1)}h away)`);
          const result = await authorizeSessionPayment(s.id);
          // v1.117.0 — a declined card waiting for its next retry is not news; say nothing.
          if (result.error && !result.waiting) {
            console.warn(`[accountability] Auth skipped for ${s.id.slice(0, 8)}: ${result.error}`);

            // v1.117.0 — the bank declined the card. Tell the payer (and whoever booked it),
            // once per visit, with "Try the card again" one tap away. See utils/holdDecline.js.
            if (result.declined && !(s.notifications_sent || "").includes("hold_declined_told")) {
              try {
                await require("../utils/holdDecline").notifyHoldDeclined(db, {
                  id: s.id, billing_user_id: s.billing_user_id, family_user_id: s.family_user_id,
                  caregiver_first: s.caregiver_first, recipient_first_name: s.recipient_first_name,
                }, { card: result.card, code: result.code, hoursUntil });
                await db.prepare(
                  "UPDATE care_sessions SET notifications_sent = COALESCE(notifications_sent, '') || ',hold_declined_told' WHERE id = ?"
                ).run(s.id);
              } catch (e) { captureException(e, { where: "accountability: notify hold declined", sessionId: s.id }); }
            }
            // v1.105.124 — a skipped authorization used to end here, at a console.warn
            // nobody reads. On Aug 22 this ran ~24h ahead of Julia's visit, skipped
            // silently, and the first signal anyone got was the capture failing AFTER
            // she had already worked the shift. The bug cost one session; the silence
            // cost the chance to fix it before she left the house.
            //
            // `demo_session_blocked` is the one expected outcome and stays quiet.
            // ─── v1.106.11 — tell the person who can fix it, once, in words ───
            //
            // Three things were wrong with this alert, and Pete hit all three at once:
            //
            //  1. It fired EVERY MINUTE for the whole 25-hour window. Fourteen identical
            //     pushes in thirteen minutes. Nothing recorded that the warning had been sent.
            //  2. The body was Stripe's developer prose forwarded verbatim — "You cannot
            //     confirm this PaymentIntent because it's missing a payment method. You can
            //     either update the PaymentIntent with..." — truncated on a phone to a
            //     fragment that ends mid-word and means nothing to anyone.
            //  3. It went only to admins, and tapping it opened the SESSION screen, which
            //     offers "change time" and "cancel". The one thing that would fix it — adding
            //     a card — was not reachable from the thing telling you it was missing.
            //
            // So: once per session, in plain language, and when the cause is a missing payment
            // method the payer gets it too, with a tap that lands on their payment settings.
            if (result.error !== "demo_session_blocked" && !warnedAlready) {
              const noCard = result.error === "no_payment_method";
              captureException(new Error(`Payment authorization skipped: ${result.error}`), {
                where: "accountability: pollPaymentAuthorizations",
                sessionId: s.id,
                reason: result.error,
                hoursUntilSession: Number(hoursUntil.toFixed(1)),
              });

              const who = s.caregiver_name || "A caregiver";
              const when = hoursUntil < 1 ? "in under an hour" : `in ${hoursUntil.toFixed(0)}h`;
              const forWhom = s.recipient_first_name ? ` for ${s.recipient_first_name}` : "";

              try {
                const { notifyAdmins, sendPushToUser } = require("./push");

                if (noCard) {
                  // The payer is the only person who can resolve this.
                  const payerId = result.payerUserId || s.billing_user_id || s.family_user_id;
                  if (payerId) {
                    sendPushToUser(payerId, {
                      title: "Add a payment method",
                      body: `${who} is booked${forWhom} ${when}, and there's no card or bank account saved to pay for it. Tap to add one.`,
                      data: { type: "payment_method_needed", sessionId: s.id, page: "payments" },
                    }, "payment_method_needed").catch(() => {});
                  }
                  notifyAdmins("payment_authorization_failed", {
                    title: "A shift is not funded",
                    body: `${who} works ${when}${forWhom} and ${s.payer_first_name || "the payer"} has no saved payment method. They've been asked to add one.`,
                    data: { type: "payment_authorization_failed", sessionId: s.id, reason: result.error, page: "sessions" },
                  });
                } else {
                  // A real failure. Say what we know without pasting a stack trace at a human;
                  // the full reason is in Sentry, tagged with the session.
                  // v1.117.0 — a decline says which card and why, and that the payer was told.
                  notifyAdmins("payment_authorization_failed", {
                    title: "A shift is not funded",
                    body: result.declined
                      ? `${who} works ${when}${forWhom}. ${result.error} ${s.payer_first_name || "The payer"} has been told and can retry from the app; InPlace also retries every few hours.`
                      : `${who} works ${when}${forWhom} and the card couldn't be pre-authorized. Check Sentry for session ${s.id.slice(0, 8)}.`,
                    data: { type: "payment_authorization_failed", sessionId: s.id, reason: result.error, page: "sessions" },
                  });
                }

                // Record it so this is a warning, not a drumbeat. Same shape the check-in
                // nudge and no-show flags use.
                await db.prepare(
                  "UPDATE care_sessions SET notifications_sent = COALESCE(notifications_sent, '') || ',unfunded_warned' WHERE id = ?"
                ).run(s.id);
              } catch (e) {
                captureException(e, { where: "accountability: unfunded-shift notify failed" });
              }
            }
          }
        }
      } catch (err) {
        console.error(`[accountability] Auth poll error for ${s.id.slice(0, 8)}:`, err.message);
      }
    }
  } catch (err) {
    console.error("[accountability] pollPaymentAuthorizations error:", err.message);
  }
}

/**
 * Detect late check-ins and flag sessions.
 * Called every poll cycle from server.js.
 */
async function pollLateCheckIns() {
  try {
    const db = await getDb();

    // Find in_progress sessions where check-in was late
    // (checked in 10+ minutes after scheduled start, not yet flagged)
    // Include care recipient timezone for accurate timing
    const sessions = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.family_user_id,
        cs.caregiver_id, cs.late_check_in, cs.flex_timing,
        vl.check_in_time,
        cp.user_id AS caregiver_user_id,
        u.first_name AS cg_first,
        cr.timezone AS care_timezone
      FROM care_sessions cs
      JOIN visit_logs vl ON cs.id = vl.session_id
      JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      JOIN users u ON cp.user_id = u.id
      JOIN users fu ON cs.family_user_id = fu.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      WHERE cs.status = 'in_progress'
        AND cs.late_check_in = 0
        AND vl.check_in_time IS NOT NULL
        AND (fu.is_demo IS NULL OR fu.is_demo = 0)
        AND (u.is_demo IS NULL OR u.is_demo = 0)
    `).all();

    if (!sessions || sessions.length === 0) return;

    for (const s of sessions) {
      try {
        const tz = s.care_timezone || 'America/New_York';
        const dateStr = s.scheduled_date.split('T')[0];
        // v1.105.124 — same mixed-frame bug as the check-in route, second site.
        // `s.check_in_time` comes out of Postgres as a REAL instant, so it must be
        // compared against a real instant. This poller sweeps every in-progress
        // session with late_check_in = 0, so the shifted version did not just
        // mis-record one visit — it stood ready to re-flag on-time caregivers as
        // four hours late, continuously.
        const scheduledStart = zonedDateTimeToInstant(dateStr, s.scheduled_time, tz);
        const checkInTime = new Date(s.check_in_time);
        const lateMinutes = Math.floor((checkInTime - scheduledStart) / 60000);

        // v1.128.0 — the visit's own arrival window (strict 10, flexible/open 30).
        if (lateMinutes >= arrivalWindowMinutes(s.flex_timing)) {
          await db.prepare(`
            UPDATE care_sessions SET late_check_in = 1, late_minutes = ? WHERE id = ?
          `).run(lateMinutes, s.id);

          console.log(`[accountability] Flagged late check-in: session ${s.id.slice(0, 8)}, ${lateMinutes} min late`);

          // Notify family — push notification with choice
          // The family will see this on their dashboard and can choose extend/truncate
        }
      } catch (err) {
        console.error(`[accountability] Late check-in poll error for ${s.id.slice(0, 8)}:`, err.message);
      }
    }
  } catch (err) {
    console.error("[accountability] pollLateCheckIns error:", err.message);
  }
}

/**
 * Cancel a visit the caregiver never checked in for: no charge, both sides told, caregiver
 * paused for review, a ticket for the admin. One place, so the poller's cancel at the
 * scheduled end and the family's "Cancel the visit" do exactly the same thing. (v1.128.0)
 *
 * `s` needs: id, scheduled_date, scheduled_time, family_user_id, caregiver_user_id,
 * recipient_name, caregiver_first_name. `by` is 'system' or 'family'.
 * Returns false if the visit was no longer waiting on a check-in (someone got there first).
 */
async function markCaregiverNoShow(db, s, { by = "system" } = {}) {
  // Guarded on the state we expect, so a check-in that lands in the same moment wins.
  const r = await db.prepare(`
    UPDATE care_sessions SET
      caregiver_no_show = 1,
      caregiver_no_show_at = NOW(),
      status = 'cancelled',
      cancelled_at = NOW(),
      cancelled_by = ?,
      notifications_sent = COALESCE(notifications_sent, '') || ',no_show_flagged',
      review_required = 1
    WHERE id = ? AND status = 'confirmed' AND COALESCE(caregiver_no_show, 0) = 0
  `).run(by, s.id);
  if (!r || !r.changes) return false;

  // Void the payment authorization if it exists.
  // v1.105.48 — the result used to be dropped, and the family push below promises
  // "no payment will be charged". If the void failed that promise was false and the
  // hold stayed on the card, with only a console line recording it.
  const voidedNoShow = await voidSessionPayment(s.id);
  if (voidedNoShow?.error) {
    captureException(new Error(`Void failed on no-show cancel: ${voidedNoShow.error}`), {
      where: "accountability: no-show void", sessionId: s.id,
    });
  }

  const recipientName = s.recipient_name || 'your client';
  const familyCancelled = by === "family";

  // ─── Notify caregiver that session was marked no-show ───
  if (s.caregiver_user_id) {
    sendPushToUser(s.caregiver_user_id, {
      title: "Session Cancelled — No Check-In",
      body: familyCancelled
        ? `Your session for ${recipientName} on ${s.scheduled_date} was cancelled by the family because no check-in was recorded.`
        : `Your session for ${recipientName} on ${s.scheduled_date} was cancelled because no check-in was recorded before its scheduled end.`,
      data: { type: "no_show_cancelled", sessionId: s.id },
    }, "no_show_cancelled").catch(() => {});
    if (_emitToUser) {
      _emitToUser(s.caregiver_user_id, "session_update", {
        sessionId: s.id, status: "cancelled", reason: "no_show",
        message: `Session for ${recipientName} cancelled — no check-in recorded.`,
      });
    }
  }

  // ─── Notify family that caregiver didn't show ───
  // A family that cancelled it themselves already knows; they get the socket update only.
  if (s.family_user_id) {
    const caregiverName = s.caregiver_first_name || 'Your caregiver';
    if (!familyCancelled) {
      sendPushToUser(s.family_user_id, {
        title: "Caregiver No-Show",
        body: `${caregiverName} did not check in for ${recipientName}'s session. The session has been cancelled and no payment will be charged.`,
        data: { type: "caregiver_no_show", sessionId: s.id },
      }, "caregiver_no_show").catch(() => {});
    }
    if (_emitToUser) {
      _emitToUser(s.family_user_id, "session_update", {
        sessionId: s.id, status: "cancelled", reason: "caregiver_no_show",
        message: `${caregiverName} did not check in. Session cancelled — no charge.`,
      });
    }
  }

  // ─── Pause caregiver's account pending admin review (only if not already paused) ───
  try {
    const cgProfile = await db.prepare("SELECT id, account_paused FROM caregiver_profiles WHERE user_id = ?").get(s.caregiver_user_id);
    if (cgProfile && !cgProfile.account_paused) {
      await db.prepare(`
        UPDATE caregiver_profiles SET
          is_available = 0,
          account_paused = 1,
          account_paused_reason = 'No-show: missed session on ' || ?,
          account_paused_at = NOW()
        WHERE id = ?
      `).run(s.scheduled_date, cgProfile.id);
      console.log(`[accountability] Paused caregiver ${s.caregiver_user_id} for no-show`);
    } else if (cgProfile?.account_paused) {
      console.log(`[accountability] Caregiver ${s.caregiver_user_id} already paused — skipping`);
    }
  } catch (pauseErr) {
    console.error(`[accountability] Failed to pause caregiver account:`, pauseErr.message);
  }

  console.log(`[accountability] Caregiver no-show (${by}): session ${s.id.slice(0, 8)} — notified, account paused`);

  // Auto-create system ticket for no-show
  try {
    if (ticketRouter.createSystemTicket) {
      await ticketRouter.createSystemTicket({
        subject: `No-show: ${s.caregiver_first_name || 'Caregiver'} missed session ${s.id.slice(0, 8)}`,
        description: `Caregiver did not check in for scheduled session on ${s.scheduled_date} at ${s.scheduled_time}. `
          + (familyCancelled ? "The family cancelled the visit. " : "Cancelled at the visit's scheduled end. ")
          + "Account has been paused.",
        category: 'visit_issue',
        priority: 'high',
        relatedUserId: s.caregiver_user_id,
        relatedSessionId: s.id,
      });
    }
  } catch (ticketErr) { console.error('[accountability] Failed to create no-show ticket:', ticketErr.message); }

  return true;
}

/**
 * Caregiver no-shows. Called every poll cycle from server.js.
 *
 * v1.128.0 — this used to CANCEL every visit 30 minutes after its start if nobody had checked
 * in. Nov 14: Tina was on her way for a 9:00 visit the record still said was 8:00, and it was
 * cancelled at 8:30 with her card hold voided. Now the family is ASKED when the arrival
 * window runs out (server.js overdue alert + the Needs-you "hasn't checked in" item), and this
 * poller only cancels once the visit's scheduled END has passed with no check-in (Pete:
 * "Keep waiting, cancel at end"). A visit with a time change waiting on an answer is left
 * alone entirely: its start is about to move.
 */
async function pollCaregiverNoShows() {
  try {
    const db = await getDb();

    const sessions = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.family_user_id,
        cs.caregiver_id, cs.caregiver_no_show, cs.notifications_sent,
        cs.duration_hours, cs.flex_timing, cs.checkin_window_minutes,
        cp.user_id AS caregiver_user_id,
        cr.first_name || ' ' || cr.last_name AS recipient_name,
        cr.timezone AS care_timezone,
        cu.first_name AS caregiver_first_name
      FROM care_sessions cs
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users cu ON cp.user_id = cu.id
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      JOIN users u ON cs.family_user_id = u.id
      WHERE cs.status = 'confirmed'
        AND cs.caregiver_no_show = 0
        AND cs.caregiver_id IS NOT NULL
        AND cs.pending_time_change_id IS NULL
        AND (u.is_demo IS NULL OR u.is_demo = 0)
        AND (cu.is_demo IS NULL OR cu.is_demo = 0)
        AND cs.scheduled_date IS NOT NULL
        AND cs.scheduled_time IS NOT NULL
        -- v1.105.77 — notifications_sent is a bare nullable TEXT with no default, and in SQL
        -- NULL NOT LIKE '...' evaluates to NULL, not TRUE. Without the IS NULL arm this
        -- excluded every session that had never been notified — exactly the population this
        -- poller exists for.
        AND (cs.notifications_sent IS NULL OR cs.notifications_sent NOT LIKE '%no_show_flagged%')
        AND NOT EXISTS (
          SELECT 1 FROM admin_audit_log
          WHERE target_id = cs.id::text AND action = 'restore_session'
        )
    `).all();

    if (!sessions || sessions.length === 0) return;

    for (const s of sessions) {
      try {
        const tz = s.care_timezone || 'America/New_York';
        const now = getNowInZone(tz);
        const dateStr = s.scheduled_date.split('T')[0];
        const scheduledStart = buildDateTimeInZone(dateStr, s.scheduled_time, tz);
        const minutesPastStart = (now - scheduledStart) / 60000;
        const deadline = checkInDeadlineMinutes(s);
        const cancelAt = noShowCancelMinutes(s);

        // ── A nudge to the caregiver ten minutes before the check-in deadline ──
        if (minutesPastStart >= Math.max(0, deadline - 10) && minutesPastStart < cancelAt
            && !(s.notifications_sent || '').includes('checkin_nudge')
            && s.caregiver_user_id) {
          const nudgeRecipName = s.recipient_name || 'your client';
          sendPushToUser(s.caregiver_user_id, {
            title: "Check In for Your Visit",
            body: `Your visit with ${nudgeRecipName} has started. Tap to check in when you arrive.`,
            data: { type: "checkin_nudge", sessionId: s.id },
          }, "checkin_nudge").catch(() => {});
          if (_emitToUser) {
            _emitToUser(s.caregiver_user_id, "checkin_nudge", {
              sessionId: s.id,
              message: `Check in for your visit with ${nudgeRecipName} when you arrive.`,
            });
          }
          await db.prepare(`
            UPDATE care_sessions SET notifications_sent = COALESCE(notifications_sent, '') || ',checkin_nudge'
            WHERE id = ?
          `).run(s.id);
        }

        // ── The visit's scheduled end came and went with no check-in ──
        if (minutesPastStart >= cancelAt) {
          await markCaregiverNoShow(db, s, { by: "system" });
        }
      } catch (err) {
        console.error(`[accountability] No-show poll error for ${s.id.slice(0, 8)}:`, err.message);
      }
    }
  } catch (err) {
    console.error("[accountability] pollCaregiverNoShows error:", err.message);
  }
}

/**
 * Auto-default late resolution to 'truncate' if family hasn't responded within 15 minutes.
 */
async function pollLateResolutionDefaults() {
  try {
    const db = await getDb();
    const unresolved = await db.prepare(`
      SELECT id, late_minutes FROM care_sessions
      WHERE late_check_in = 1
        AND late_resolution IS NULL
        AND status = 'in_progress'
    `).all();

    if (!unresolved || unresolved.length === 0) return;

    // Default to truncate after 15 minutes of no response from family
    // We check if the session has been in_progress for at least 15 min since being flagged late
    for (const s of unresolved) {
      // Simple approach: if flagged and no resolution after some time, default truncate
      await db.prepare(`
        UPDATE care_sessions SET
          late_resolution = 'truncate',
          late_resolution_at = NOW()
        WHERE id = ?
          AND late_check_in = 1
          AND late_resolution IS NULL
          AND updated_at < NOW() - INTERVAL '15 minutes'
      `).run(s.id);
    }
  } catch (err) {
    console.error("[accountability] pollLateResolutionDefaults error:", err.message);
  }
}


// ─── POST /api/accountability/incident — Report a safety incident ───
router.post("/incident", async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.id;
    const { incidentType, sessionId, involvedPersonName, description, severity } = req.body;

    if (!incidentType || !description || description.trim().length < 10) {
      return res.status(400).json({ error: "Incident type and description (min 10 chars) are required" });
    }

    const flagId = uuid();
    const severityLevel = severity || (
      ['abuse', 'neglect', 'theft', 'threat'].some(t => incidentType.includes(t)) ? 'high' : 'medium'
    );

    // Build the message that admin will see
    const sessionInfo = sessionId ? await db.prepare(
      `SELECT cs.scheduled_date, cs.scheduled_time, cs.service_type,
              cr.first_name || ' ' || cr.last_name AS recipient_name,
              u2.first_name || ' ' || u2.last_name AS caregiver_name
       FROM care_sessions cs
       LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
       LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
       LEFT JOIN users u2 ON cp.user_id = u2.id
       WHERE cs.id = ?`
    ).get(sessionId) : null;

    let fullMessage = `[INCIDENT REPORT — ${incidentType.replace(/_/g, ' ').toUpperCase()}]\n`;
    if (involvedPersonName) fullMessage += `Person involved: ${involvedPersonName}\n`;
    if (sessionInfo) fullMessage += `Session: ${sessionInfo.scheduled_date} ${sessionInfo.scheduled_time} — ${sessionInfo.recipient_name} w/ ${sessionInfo.caregiver_name || 'unassigned'}\n`;
    fullMessage += `\n${description.trim()}`;

    await db.prepare(`
      INSERT INTO safety_flags (id, user_id, flag_type, user_message, status, severity, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?, NOW())
    `).run(flagId, userId, 'incident_report', fullMessage.substring(0, 2000), severityLevel);

    // Log the event
    await db.prepare(`
      INSERT INTO safety_flag_events (id, safety_flag_id, event_type, actor_id, actor_label, content, created_at)
      VALUES (?, ?, 'created', ?, ?, ?, NOW())
    `).run(uuid(), flagId, userId, req.user.first_name || 'User', `Incident reported: ${incidentType}`);

    // Notify all admins via push
    const admins = await db.prepare("SELECT id FROM users WHERE is_admin = 1 AND COALESCE(is_demo, 0) = 0").all();
    const reporter = await db.prepare("SELECT first_name, last_name FROM users WHERE id = ?").get(userId);
    const reporterName = reporter ? `${reporter.first_name} ${reporter.last_name}` : 'A user';
    for (const admin of admins) {
      try {
        await sendPushToUser(admin.id, {
          title: '🚨 Incident Report Filed',
          // v1.105.39 — the incident TYPE is health information about the care recipient
          // ("fall", "medication error"). It went to admins' lock screens. The queue is one
          // tap away and this is a 24-hour-response commitment, not a glance-and-forget.
          body: `${reporterName} filed an incident report. Tap to review.`,
          data: { url: '/admin?tab=safety' },
        });
      } catch (e) { /* best-effort push */ }
      // Also create in-app notification
      try {
        await db.prepare(
          "INSERT INTO notifications (id, user_id, type, title, body, data, created_at) VALUES (?, ?, 'safety_flag', ?, ?, ?::jsonb, NOW())"
        ).run(uuid(), admin.id, 'Incident Report Filed',
          `${reporterName} reported: ${incidentType.replace(/_/g, ' ')}`,
          JSON.stringify({ flagId, incidentType }));
      } catch (e) { /* best-effort */ }
    }

    res.json({ success: true, flagId });
  } catch (err) {
    console.error("Incident report error:", err);
    res.status(500).json({ error: "Failed to submit incident report" });
  }
});

// ─── GET /api/accountability/incident-context — Get sessions & people for incident form ───
router.get("/incident-context", async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.id;

    // Get recent sessions (last 30 days) where this user is involved
    const sessions = await db.prepare(`
      SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.service_type, cs.status,
             cr.first_name || ' ' || cr.last_name AS recipient_name,
             u2.first_name || ' ' || u2.last_name AS caregiver_name
      FROM care_sessions cs
      LEFT JOIN care_recipients cr ON cs.care_recipient_id = cr.id
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      LEFT JOIN users u2 ON cp.user_id = u2.id
      WHERE (cs.family_user_id = ? OR cp.user_id = ?)
        AND cs.scheduled_date >= (CURRENT_DATE - INTERVAL '30 days')::text
      ORDER BY cs.scheduled_date DESC, cs.scheduled_time DESC
      LIMIT 20
    `).all(userId, userId);

    // Get people the user works with (care team + assigned caregivers)
    const people = await db.prepare(`
      SELECT DISTINCT u.first_name || ' ' || u.last_name AS name, u.id AS user_id
      FROM care_team_members ctm
      JOIN care_teams ct ON ctm.care_team_id = ct.id
      JOIN care_team_members ctm2 ON ctm2.care_team_id = ct.id
      JOIN users u ON ctm2.user_id = u.id
      WHERE ctm.user_id = ? AND ctm2.user_id != ?
      UNION
      SELECT DISTINCT u.first_name || ' ' || u.last_name AS name, u.id AS user_id
      FROM caregiver_assignments ca
      JOIN caregiver_profiles cp ON ca.caregiver_profile_id = cp.id
      JOIN users u ON cp.user_id = u.id
      WHERE ca.family_user_id = ? AND ca.is_active = 1
      UNION
      SELECT DISTINCT cr.first_name || ' ' || cr.last_name AS name, NULL AS user_id
      FROM care_recipients cr
      JOIN care_sessions cs ON cs.care_recipient_id = cr.id
      LEFT JOIN caregiver_profiles cp ON cs.caregiver_id = cp.id
      WHERE cp.user_id = ? OR cs.family_user_id = ?
      ORDER BY name
    `).all(userId, userId, userId, userId, userId);

    res.json({ sessions, people });
  } catch (err) {
    console.error("Incident context error:", err);
    res.status(500).json({ error: "Failed to load context" });
  }
});

// ─── Acknowledge (dismiss) a no-show alert ───
router.post("/no-show/:sessionId/acknowledge", async (req, res) => {
  try {
    const db = await getDb();
    const userId = req.user.id;
    const { sessionId } = req.params;

    // Look up the caregiver profile ID (care_sessions.caregiver_id = caregiver_profiles.id, not users.id)
    const profile = await db.prepare(
      `SELECT id FROM caregiver_profiles WHERE user_id = ?`
    ).get(userId);
    if (!profile) return res.status(404).json({ error: "Caregiver profile not found" });

    // Verify this session belongs to the requesting caregiver
    const session = await db.prepare(
      `SELECT id FROM care_sessions WHERE id = ? AND caregiver_id = ? AND caregiver_no_show = 1`
    ).get(sessionId, profile.id);
    if (!session) return res.status(404).json({ error: "Session not found" });

    await db.prepare(
      `UPDATE care_sessions SET no_show_acknowledged = 1 WHERE id = ?`
    ).run(sessionId);

    res.json({ ok: true });
  } catch (err) {
    console.error("Acknowledge no-show error:", err);
    res.status(500).json({ error: "Failed to acknowledge" });
  }
});

module.exports = router;
module.exports.authorizeSessionPayment = authorizeSessionPayment;
module.exports.captureSessionPayment = captureSessionPayment;
module.exports.captureSessionPay = captureSessionPay; // v1.107.0
module.exports.onBankVisitPayment = onBankVisitPayment; // v1.174.0
module.exports.chargeTip = chargeTip; // v1.108.1
module.exports.voidSessionPayment = voidSessionPayment;
module.exports.isDemoSession = isDemoSession;
module.exports.getStripe = getStripe; // v1.117.0 — admin ledger backfill reads Stripe // v1.114.2 — the check-in hold gate
module.exports.pollPaymentAuthorizations = pollPaymentAuthorizations;

// ─── v1.105.19 — settle cancellation fees whose window has closed ───
//
// "Silence is consent." Nobody acted, so the rules run. This is the poller that makes the
// zero-action default actually be the default rather than an aspiration.
//
// Two clocks, opposite directions:
//   pending  past its 24h deadline        → CAPTURE. What both parties signed up for.
//   disputed past the 5-day backstop      → VOID. If InPlace could not review a dispute in
//                                           five days, the family should not pay for that.
//                                           Failing toward not charging is the only
//                                           defensible direction when we are the ones late.
async function pollCancellationFees() {
  const { DISPUTE_BACKSTOP_HOURS } = require("../utils/cancellationFee");
  try {
    const db = await getDb();

    const due = await db.prepare(`
      SELECT id, cancel_fee_cents FROM care_sessions
      WHERE cancel_fee_status = 'pending' AND cancel_fee_deadline <= NOW()
      LIMIT 50
    `).all();
    for (const s of due) {
      try {
        const r = await captureSessionPayment(s.id, s.cancel_fee_cents);
        if (r?.error) {
          console.warn(`[accountability] cancel-fee capture failed for ${s.id.slice(0,8)}: ${r.error}`);
          continue; // leave pending; retried next tick until the authorization dies
        }
        await db.prepare(
          "UPDATE care_sessions SET cancel_fee_status = 'charged', cancel_fee_decided_at = NOW() WHERE id = ?"
        ).run(s.id);
        console.log(`[accountability] cancellation fee charged for ${s.id.slice(0,8)}`);
      } catch (e) {
        console.error(`[accountability] cancel-fee capture threw for ${s.id.slice(0,8)}:`, e.message);
      }
    }

    const stale = await db.prepare(`
      SELECT id FROM care_sessions
      WHERE cancel_fee_status = 'disputed'
        AND cancel_fee_decided_at <= NOW() - INTERVAL '${DISPUTE_BACKSTOP_HOURS} hours'
      LIMIT 50
    `).all();
    for (const s of stale) {
      try {
        // v1.105.48 — this used to mark the fee 'dropped' whether or not the void worked,
        // so the record could say the fee was released while the hold stayed live on the
        // family's card. Only write 'dropped' once it actually is.
        const voidedStale = await voidSessionPayment(s.id);
        if (voidedStale?.error) {
          captureException(new Error(`Backstop void failed: ${voidedStale.error}`), {
            where: "accountability: dispute backstop void", sessionId: s.id,
          });
          continue; // leave it 'disputed' so the next sweep retries it
        }
        await db.prepare(
          "UPDATE care_sessions SET cancel_fee_status = 'dropped', cancel_fee_decided_at = NOW() WHERE id = ?"
        ).run(s.id);
        console.log(`[accountability] disputed cancellation fee dropped unreviewed for ${s.id.slice(0,8)}`);
      } catch (e) {
        console.error(`[accountability] backstop void failed for ${s.id.slice(0,8)}:`, e.message);
      }
    }
  } catch (err) {
    console.error("[accountability] pollCancellationFees error:", err.message);
  }
}

module.exports.pollCancellationFees = pollCancellationFees;

module.exports.pollLateCheckIns = pollLateCheckIns;
module.exports.pollCaregiverNoShows = pollCaregiverNoShows;
module.exports.markCaregiverNoShow = markCaregiverNoShow; // v1.128.0 — the family's "Cancel the visit"
module.exports.pollLateResolutionDefaults = pollLateResolutionDefaults;
module.exports.setEmitToUser = setEmitToUser;
