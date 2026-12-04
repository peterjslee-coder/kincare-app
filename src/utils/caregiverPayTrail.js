// ─── v1.173.0 — Where did a caregiver's money go? ───
//
// Pete, 12/3: "kay says she has only been paid for one session. I don't know how to tell if
// and when she got paid." The drawer said "paid" for every visit, and that was true — the
// family's card was charged and the caregiver's share landed in her Stripe account. What
// nobody could see was the second leg: Stripe sweeping that balance to her BANK. Stripe
// batches a caregiver's visits into one deposit, and a new Express account's first deposit
// waits about a week, so four visits can arrive as one line on a bank statement — which
// reads, to the caregiver, as "paid for one session".
//
// This asks Stripe live, every time, instead of mirroring it through webhooks: the answer is
// always current, there is nothing to backfill, and there is no Connect webhook endpoint to
// configure. Read-only — it never moves money.
//
// The three legs, per visit:
//   1. charged    — a transfer to her connected account exists (platform side)
//   2. in Stripe  — the matching py_ balance transaction on HER account (net of InPlace's fee)
//   3. in bank    — the payout that swept that balance transaction, and its arrival date
//
// A completed visit with no transfer at all is reported too: that is the "she worked it and
// no money moved" case, and it must not be invisible.

const MAX_PAYOUTS = 12;

function iso(unix) {
  return unix ? new Date(unix * 1000).toISOString() : null;
}

function legFor(bt, payout) {
  if (payout) {
    if (payout.status === "paid") return { state: "in_bank", date: iso(payout.arrival_date) };
    if (payout.status === "failed" || payout.status === "canceled") {
      return { state: "payout_failed", date: iso(payout.arrival_date), detail: payout.failure_message || null };
    }
    return { state: "on_the_way", date: iso(payout.arrival_date) };
  }
  if (bt) {
    const availableAt = bt.available_on ? bt.available_on * 1000 : 0;
    if (availableAt > Date.now()) return { state: "held", date: iso(bt.available_on) };
    return { state: "available", date: iso(bt.available_on) };
  }
  return { state: "sent", date: null };
}

/**
 * @param {object} stripe  a Stripe client
 * @param {string} accountId  the caregiver's connected account (acct_…)
 * @returns {Promise<object>} { account, balance, items, payouts }
 */
async function buildPayTrail(stripe, accountId) {
  const opt = { stripeAccount: accountId };

  const [account, balance, transfers, bts, payoutList] = await Promise.all([
    stripe.accounts.retrieve(accountId),
    stripe.balance.retrieve({}, opt).catch(() => null),
    stripe.transfers.list({ destination: accountId, limit: 100, expand: ["data.source_transaction"] }),
    stripe.balanceTransactions.list({ limit: 100 }, opt).catch(() => ({ data: [] })),
    stripe.payouts.list({ limit: MAX_PAYOUTS }, opt).catch(() => ({ data: [] })),
  ]);

  // py_… (the payment as seen on her account) → its balance transaction
  const btBySource = new Map();
  for (const bt of bts.data || []) if (bt.source) btBySource.set(bt.source, bt);

  // Which payout swept which balance transaction. One call per payout, capped.
  const payoutBySource = new Map();
  const payouts = payoutList.data || [];
  await Promise.all(payouts.map(async (po) => {
    try {
      const swept = await stripe.balanceTransactions.list({ payout: po.id, limit: 100 }, opt);
      for (const bt of swept.data || []) {
        if (bt.source && bt.source !== po.id) {
          payoutBySource.set(bt.source, po);
          if (!btBySource.has(bt.source)) btBySource.set(bt.source, bt);
        }
      }
    } catch (_) { /* a payout we can't open still shows in the payouts list */ }
  }));

  const items = (transfers.data || []).map((tr) => {
    const charge = tr.source_transaction && typeof tr.source_transaction === "object" ? tr.source_transaction : null;
    const meta = charge?.metadata || {};
    const piId = charge && (typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id);
    const bt = tr.destination_payment ? btBySource.get(tr.destination_payment) : null;
    const payout = tr.destination_payment ? payoutBySource.get(tr.destination_payment) : null;
    const appFee = Number(charge?.application_fee_amount) || 0;
    const netCents = bt ? bt.net : (tr.amount - (tr.amount_reversed || 0) - appFee);
    const leg = tr.reversed
      ? { state: "reversed", date: null }
      : legFor(bt, payout);
    return {
      transferId: tr.id,
      paymentIntentId: piId || (tr.transfer_group || "").replace(/^group_/, "") || null,
      sessionId: meta.inplace_session_id || null,
      kind: meta.type === "session_tip" ? "tip" : (meta.type || "visit"),
      description: charge?.description || null,
      sentAt: iso(tr.created),
      netCents,
      payoutId: payout?.id || null,
      ...leg,
    };
  });

  const bank = (account.external_accounts?.data || []).find((x) => x.default_for_currency) || account.external_accounts?.data?.[0] || null;
  const sum = (arr) => (arr || []).filter((b) => b.currency === "usd").reduce((s, b) => s + b.amount, 0);

  return {
    account: {
      id: accountId,
      payoutsEnabled: !!account.payouts_enabled,
      schedule: account.settings?.payouts?.schedule || null,
      bank: bank ? { name: bank.bank_name || null, last4: bank.last4 || null } : null,
      disabledReason: account.requirements?.disabled_reason || null,
    },
    balance: balance ? { availableCents: sum(balance.available), pendingCents: sum(balance.pending) } : null,
    payouts: payouts.map((po) => ({
      id: po.id, amountCents: po.amount, status: po.status,
      arrivalDate: iso(po.arrival_date), createdAt: iso(po.created), failure: po.failure_message || null,
    })),
    items,
  };
}

/**
 * The whole answer for one user, shared by the admin drawer and the caregiver's own
 * Payments tab so the two can never disagree. Returns null when the user doesn't exist.
 * audience "caregiver" drops Stripe object ids — she needs dates and amounts, not handles.
 */
async function payTrailForUser(db, stripeFactory, userId, { audience = "admin" } = {}) {
  const row = await db.prepare(`
    SELECT u.id, u.is_demo, cp.id AS cp_id,
           COALESCE(cp.stripe_account_id, u.stripe_account_id) AS acct
      FROM users u LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id
     WHERE u.id = ?
  `).get(userId);
  if (!row) return null;
  if (!row.cp_id) return { connected: false, reason: "not_caregiver", visits: [] };
  // Dev Rule 7 — demo data never reaches Stripe.
  if (Number(row.is_demo) === 1) return { connected: false, reason: "demo", visits: [] };

  // Her worked visits from our side, so a visit with NO money behind it still shows.
  const rows = await db.prepare(`
    SELECT cs.id, cs.scheduled_date, cs.scheduled_time, cs.status, cs.payment_status,
           cs.stripe_payment_intent_id,
           cr.first_name || ' ' || COALESCE(cr.last_name, '') AS recipient_name
      FROM care_sessions cs
      LEFT JOIN care_recipients cr ON cr.id = cs.care_recipient_id
     WHERE cs.caregiver_id = ? AND cs.status IN ('completed', 'in_progress')
     ORDER BY cs.scheduled_date DESC, cs.scheduled_time DESC
     LIMIT 100
  `).all(row.cp_id);
  const visit = (v, items) => ({
    id: v.id, date: v.scheduled_date, time: v.scheduled_time, status: v.status,
    paymentStatus: v.payment_status || null, recipientName: (v.recipient_name || "").trim() || null,
    items,
  });

  if (!row.acct) return { connected: false, reason: "no_stripe_account", visits: rows.map((v) => visit(v, [])) };

  const trail = await buildPayTrail(stripeFactory(), row.acct);

  // Fill a missing session link from our own records (older charges may lack metadata).
  const byPi = new Map(rows.filter((v) => v.stripe_payment_intent_id).map((v) => [v.stripe_payment_intent_id, v.id]));
  for (const it of trail.items) if (!it.sessionId && it.paymentIntentId) it.sessionId = byPi.get(it.paymentIntentId) || null;

  const strip = (it) => {
    if (audience === "admin") return it;
    const { transferId, paymentIntentId, payoutId, ...rest } = it;
    return rest;
  };
  const bySession = new Map();
  for (const it of trail.items) {
    if (!it.sessionId) continue;
    if (!bySession.has(it.sessionId)) bySession.set(it.sessionId, []);
    bySession.get(it.sessionId).push(strip(it));
  }
  const known = new Set(rows.map((v) => v.id));
  const account = audience === "admin" ? trail.account : { ...trail.account, id: undefined };
  return {
    connected: true,
    account,
    balance: trail.balance,
    payouts: audience === "admin" ? trail.payouts : trail.payouts.map(({ id, ...p }) => p),
    visits: rows.map((v) => visit(v, bySession.get(v.id) || [])),
    // Money that reached her for something that isn't one of her worked visits (manual
    // payments, mileage, a visit since reassigned) — shown, never dropped.
    other: trail.items.filter((it) => !it.sessionId || !known.has(it.sessionId)).map(strip),
    checkedAt: new Date().toISOString(),
  };
}

module.exports = { buildPayTrail, payTrailForUser, legFor };
