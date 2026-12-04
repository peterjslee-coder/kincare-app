// v1.173.0 — the pay trail. The case it was built for: four visits, all paid, swept into ONE
// bank deposit, read by the caregiver as "paid for one session".
const { buildPayTrail, payTrailForUser, legFor } = require("../../src/utils/caregiverPayTrail");

const DAY = 86400;
const now = Math.floor(Date.now() / 1000);

function fakeStripe() {
  const charge = (sid, type = "session_authorization") => ({
    id: "ch_" + sid, payment_intent: "pi_" + sid, application_fee_amount: 2000,
    description: "Care session", metadata: { inplace_session_id: sid, type },
  });
  const transfers = [
    { id: "tr_1", amount: 12000, destination_payment: "py_1", created: now - 10 * DAY, source_transaction: charge("s1") },
    { id: "tr_2", amount: 12000, destination_payment: "py_2", created: now - 9 * DAY, source_transaction: charge("s2") },
    { id: "tr_3", amount: 12000, destination_payment: "py_3", created: now - 8 * DAY, source_transaction: charge("s3") },
    { id: "tr_4", amount: 12000, destination_payment: "py_4", created: now - 7 * DAY, source_transaction: charge("s4") },
    { id: "tr_5", amount: 900, destination_payment: "py_5", created: now - 1 * DAY, source_transaction: charge("s4", "session_tip") },
    { id: "tr_6", amount: 5000, destination_payment: "py_6", created: now - 1 * DAY, source_transaction: charge("s9") },
  ];
  const bt = (src, net, availDays) => ({ id: "txn_" + src, source: src, net, available_on: now + availDays * DAY });
  const all = [bt("py_1", 10000, -3), bt("py_2", 10000, -3), bt("py_3", 10000, -3), bt("py_4", 10000, -3),
    bt("py_5", 800, 2), bt("py_6", 4000, -1)];
  const calls = [];
  return {
    calls,
    accounts: { retrieve: async () => ({ payouts_enabled: true, settings: { payouts: { schedule: { interval: "daily", delay_days: 2 } } },
      external_accounts: { data: [{ default_for_currency: true, bank_name: "TEST BANK", last4: "6789" }] }, requirements: {} }) },
    balance: { retrieve: async (_p, opt) => { calls.push(["balance", opt]); return { available: [{ currency: "usd", amount: 4000 }], pending: [{ currency: "usd", amount: 800 }] }; } },
    transfers: { list: async (p) => { calls.push(["transfers", p]); return { data: transfers }; } },
    payouts: { list: async (_p, opt) => { calls.push(["payouts", opt]); return { data: [{ id: "po_1", amount: 40000, status: "paid", arrival_date: now - 2 * DAY, created: now - 4 * DAY }] }; } },
    balanceTransactions: { list: async (p, opt) => {
      calls.push(["bts", p, opt]);
      if (p.payout === "po_1") return { data: [all[0], all[1], all[2], all[3], { source: "po_1", net: -40000 }] };
      return { data: all };
    } },
  };
}

describe("buildPayTrail", () => {
  test("four visits in one deposit all read as in the bank, on the deposit's date", async () => {
    const t = await buildPayTrail(fakeStripe(), "acct_x");
    const byS = Object.fromEntries(t.items.filter((i) => i.kind !== "tip").map((i) => [i.sessionId, i]));
    for (const s of ["s1", "s2", "s3", "s4"]) {
      expect(byS[s].state).toBe("in_bank");
      expect(byS[s].payoutId).toBe("po_1");
      expect(byS[s].netCents).toBe(10000);
    }
    expect(t.payouts).toHaveLength(1);
    expect(t.payouts[0].amountCents).toBe(40000);
  });

  test("money not yet swept says so — held until a date, or waiting for the next deposit", async () => {
    const t = await buildPayTrail(fakeStripe(), "acct_x");
    const tip = t.items.find((i) => i.kind === "tip");
    expect(tip.state).toBe("held");
    expect(t.items.find((i) => i.sessionId === "s9").state).toBe("available");
  });

  test("her account's balance and payouts are read AS her account", async () => {
    const s = fakeStripe();
    await buildPayTrail(s, "acct_x");
    expect(s.calls.find((c) => c[0] === "payouts")[1]).toEqual({ stripeAccount: "acct_x" });
    expect(s.calls.find((c) => c[0] === "balance")[1]).toEqual({ stripeAccount: "acct_x" });
    expect(s.calls.find((c) => c[0] === "transfers")[1].destination).toBe("acct_x");
  });

  test("legFor: a failed deposit is never shown as paid", () => {
    expect(legFor(null, { status: "failed", arrival_date: now, failure_message: "account_closed" }).state).toBe("payout_failed");
    expect(legFor(null, { status: "in_transit", arrival_date: now }).state).toBe("on_the_way");
  });
});

describe("payTrailForUser", () => {
  const db = (user, visits) => ({
    prepare: (sql) => ({
      get: async () => user,
      all: async () => (/care_sessions/.test(sql) ? visits : []),
    }),
  });
  const visits = ["s1", "s2", "s3", "s4", "s5"].map((id, i) => ({ id, scheduled_date: `2026-11-2${i}`, scheduled_time: "09:00", status: "completed", payment_status: id === "s5" ? null : "paid", recipient_name: "Jane Doe" }));

  test("demo accounts never reach Stripe", async () => {
    let touched = false;
    const out = await payTrailForUser(db({ id: "u", is_demo: 1, cp_id: "cp", acct: "acct_x" }, visits), () => { touched = true; return fakeStripe(); }, "u");
    expect(out.connected).toBe(false);
    expect(touched).toBe(false);
  });

  test("a worked visit with no money behind it is still listed, with no items", async () => {
    const out = await payTrailForUser(db({ id: "u", is_demo: 0, cp_id: "cp", acct: "acct_x" }, visits), fakeStripe, "u");
    const s5 = out.visits.find((v) => v.id === "s5");
    expect(s5.items).toEqual([]);
    expect(out.visits.find((v) => v.id === "s4").items).toHaveLength(2); // visit + tip
    expect(out.other.map((o) => o.sessionId)).toEqual(["s9"]);
  });

  test("the caregiver's copy carries no Stripe ids", async () => {
    const out = await payTrailForUser(db({ id: "u", is_demo: 0, cp_id: "cp", acct: "acct_x" }, visits), fakeStripe, "u", { audience: "caregiver" });
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/acct_x|tr_\d|po_1|pi_s/);
    expect(out.visits[0].items[0].state).toBe("in_bank");
  });
});
