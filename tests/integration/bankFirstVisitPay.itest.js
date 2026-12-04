/**
 * v1.174.0 — the bank pays the visit; the card hold is the backup; a credit card pays the
 * card fee.
 *
 * Pete, 12/3:
 *   "bank payments as the default ... require a credit card for authorization that holds in
 *    case the bank account bounces. Stays per visit."
 *   "as soon as there's a bank account linked, it's default payment without permission unless
 *    specifically authorized by that person."
 *   "add [the credit card charge] to the fee until they add a bank account." (credit only)
 *
 * Every assertion is on what the Stripe client was actually handed.
 */
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_integration_fake";

const mockCreated = [];
const mockCaptured = [];
const mockCancelled = [];
let mockSavedMethods = [];
let mockPIs = {};
let mockBankStatus = "processing";
let mockSeq = 0; // ids unique across tests: the ledger dedupes on the PaymentIntent

const mockPm = (id) => mockSavedMethods.find((m) => m.id === id) || { id, type: "card", card: { last4: "0000" } };

jest.mock("stripe", () => jest.fn(() => ({
  paymentIntents: {
    create: jest.fn(async (args, opts) => {
      mockCreated.push({ args, opts });
      const id = `pi_${++mockSeq}`;
      const isBank = (args.payment_method_types || []).includes("us_bank_account");
      const status = args.capture_method === "manual" ? "requires_capture" : (isBank ? mockBankStatus : "succeeded");
      mockPIs[id] = { id, customer: args.customer, payment_method: args.payment_method, amount: args.amount, status, metadata: args.metadata || {} };
      return { ...mockPIs[id] };
    }),
    capture: jest.fn(async (id, args, opts) => {
      mockCaptured.push({ id, args, opts });
      if (mockPIs[id]) mockPIs[id].status = "succeeded";
      return { id, status: "succeeded", amount_received: args.amount_to_capture };
    }),
    retrieve: jest.fn(async (id, params) => {
      const pi = mockPIs[id];
      if (!pi) return { id, status: "requires_capture", customer: "cus_x", payment_method: "pm_card_1" };
      const out = { ...pi };
      if (params && params.expand && params.expand.includes("payment_method")) out.payment_method = mockPm(pi.payment_method);
      return out;
    }),
    cancel: jest.fn(async (id) => { mockCancelled.push(id); if (mockPIs[id]) mockPIs[id].status = "canceled"; return { id, status: "canceled" }; }),
  },
  paymentMethods: {
    list: jest.fn(async ({ type }) => ({ data: mockSavedMethods.filter((m) => m.type === type) })),
  },
})));

const { startHarness, stopHarness } = require("./harness");
const { v4: uuid } = require("uuid");

jest.setTimeout(180000);

let h, db, acct, captureForSession;

const CREDIT = { id: "pm_card_1", type: "card", card: { last4: "2293", brand: "visa", funding: "credit" } };
const DEBIT = { id: "pm_card_1", type: "card", card: { last4: "5555", brand: "visa", funding: "debit" } };
const BANK = { id: "pm_bank_1", type: "us_bank_account", us_bank_account: { last4: "0471", bank_name: "TRUIST BANK" } };

beforeAll(async () => {
  h = await startHarness({ routers: { "/api/payments": "../../src/routes/payments" } });
  db = h.db;
  acct = require("../../src/routes/accountability");
  ({ captureForSession } = require("../../src/utils/sessionCapture"));
  await db.prepare(
    "INSERT INTO platform_settings (key, value) VALUES ('platform_fee_percent', '20') ON CONFLICT (key) DO UPDATE SET value = '20'"
  ).run();
});
afterAll(async () => { await stopHarness(h); });

beforeEach(() => {
  mockCreated.length = 0; mockCaptured.length = 0; mockCancelled.length = 0; mockPIs = {};
  mockBankStatus = "processing";
});

/** $22 × 8h = $176 for the caregiver, $35.20 fee, $211.20 for the family. */
async function visit({ preference = null } = {}) {
  const family = await h.createUser({ firstName: "Pay", lastName: "Er" });
  await db.prepare("UPDATE users SET stripe_customer_id = ?, visit_pay_preference = ? WHERE id = ?")
    .run(`cus_${uuid().slice(0, 8)}`, preference, family.user.id);
  const { recipientId } = await h.createCareTeam({ familyUserId: family.user.id });
  const cg = await h.createUser({ firstName: "Care", lastName: "Giver", roles: ["caregiver"] });
  const profileId = uuid();
  await db.prepare(`
    INSERT INTO caregiver_profiles
      (id, user_id, hourly_rate, rate_daytime, is_background_checked, is_available,
       stripe_account_id, stripe_onboard_complete, identity_verified, created_at)
    VALUES (?, ?, 22, 22, 1, 1, ?, 1, 1, NOW())
  `).run(profileId, cg.user.id, `acct_${uuid().slice(0, 8)}`);
  await db.prepare(`
    INSERT INTO verified_documents
      (id, owner_type, owner_id, uploaded_by, category, document_type, file_data, status, created_at)
    VALUES (?, 'caregiver', ?, ?, 'identity', 'drivers_license', 'data:image/png;base64,AAAA', 'approved', NOW())
  `).run(uuid(), profileId, cg.user.id);
  const sessionId = uuid();
  await db.prepare(`
    INSERT INTO care_sessions
      (id, care_recipient_id, family_user_id, caregiver_id, service_type, status,
       scheduled_date, scheduled_time, duration_hours, proposed_rate, estimated_cost, created_at)
    VALUES (?, ?, ?, ?, 'companionship', 'confirmed', '2026-12-05', '08:00', 8, 22, 176, NOW())
  `).run(sessionId, recipientId, family.user.id, profileId);
  return { sessionId, family };
}

const settle = (sessionId) => captureForSession(db, sessionId, 17600, { where: "checkout", testMode: false });
const row = (sessionId) => db.prepare("SELECT * FROM care_sessions WHERE id = ?").get(sessionId);

describe("the hold", () => {
  test("is on the card even with a bank on file, and covers the credit card fee", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit();
    const r = await acct.authorizeSessionPayment(sessionId);
    expect(r.error).toBeUndefined();
    expect(mockCreated[0].args.payment_method).toBe("pm_card_1");
    expect(mockCreated[0].args.capture_method).toBe("manual");
    expect(mockCreated[0].args.amount).toBe(21120 + 662); // $217.82: the card backup's full price
  });

  test("on a debit card holds no card fee", async () => {
    mockSavedMethods = [BANK, DEBIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    expect(mockCreated[0].args.amount).toBe(21120);
  });
});

describe("with a bank on file, the bank pays", () => {
  test("$211.20 from the bank, no card fee, caregiver gets $176; the card hold stays open", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    const holdId = (await row(sessionId)).stripe_payment_intent_id;

    const r = await settle(sessionId);
    expect(r.captured).toBe(true);
    expect(mockCaptured.length).toBe(0); // the hold was NOT captured
    const bankCharge = mockCreated[1].args;
    expect(bankCharge.payment_method).toBe("pm_bank_1");
    expect(bankCharge.payment_method_types).toEqual(["us_bank_account"]);
    expect(bankCharge.amount).toBe(21120);
    expect(bankCharge.application_fee_amount).toBe(3520);
    expect(bankCharge.amount - bankCharge.application_fee_amount).toBe(17600);
    expect(bankCharge.metadata.type).toBe("session_bank_payment");
    expect(mockCancelled).not.toContain(holdId);

    const s = await row(sessionId);
    expect(s.payment_status).toBe("paid");
    expect(s.bank_payment_status).toBe("processing");
    expect(mockPIs[s.stripe_payment_intent_id].metadata.type).toBe("session_bank_payment");
    expect(s.stripe_payment_intent_id).not.toBe(holdId);
    expect(s.card_hold_payment_intent_id).toBe(holdId);
    const led = await db.prepare("SELECT status, family_cents, card_fee_cents FROM ledger_entries WHERE session_id = ? AND kind = 'capture'").get(sessionId);
    expect(led.status).toBe("processing");
    expect(Number(led.family_cents)).toBe(21120);
  });

  test("when it clears, the card hold is released", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    const holdId = (await row(sessionId)).stripe_payment_intent_id;
    await settle(sessionId);
    const bankPi = Object.values(mockPIs).find((p) => p.metadata.type === "session_bank_payment");

    await acct.onBankVisitPayment({ ...bankPi, status: "succeeded" }, "succeeded");
    expect(mockCancelled).toContain(holdId);
    expect((await row(sessionId)).bank_payment_status).toBe("succeeded");
    const led = await db.prepare("SELECT status FROM ledger_entries WHERE session_id = ? AND kind = 'capture'").get(sessionId);
    expect(led.status).toBe("succeeded");
    // a replayed webhook does nothing more
    await acct.onBankVisitPayment({ ...bankPi, status: "succeeded" }, "succeeded");
    expect(mockCancelled.filter((x) => x === holdId).length).toBe(1);
  });

  test("when it bounces, the card hold is captured — with the credit card fee — and the bank is not retried", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    const holdId = (await row(sessionId)).stripe_payment_intent_id;
    await settle(sessionId);
    const bankPi = Object.values(mockPIs).find((p) => p.metadata.type === "session_bank_payment");
    const created = mockCreated.length;

    const out = await acct.onBankVisitPayment({ ...bankPi, status: "requires_payment_method",
      last_payment_error: { message: "insufficient funds" } }, "failed");
    expect(out.cardCharged).toBe(true);
    expect(mockCreated.length).toBe(created); // no second bank attempt, no fresh charge
    expect(mockCaptured.length).toBe(1);
    expect(mockCaptured[0].id).toBe(holdId);
    expect(mockCaptured[0].args.amount_to_capture).toBe(21782);           // $217.82
    expect(mockCaptured[0].args.application_fee_amount).toBe(3520 + 662); // fee + card fee
    expect(mockCaptured[0].args.amount_to_capture - mockCaptured[0].args.application_fee_amount).toBe(17600);

    const s = await row(sessionId);
    expect(s.payment_status).toBe("paid");
    expect(s.bank_payment_status).toBe("failed");
    expect(s.stripe_payment_intent_id).toBe(holdId);
    const failed = await db.prepare("SELECT status FROM ledger_entries WHERE stripe_payment_intent = ?").get(bankPi.id);
    expect(failed.status).toBe("failed");

    // A replayed bounce does nothing more.
    await acct.onBankVisitPayment({ ...bankPi }, "failed");
    expect(mockCaptured.length).toBe(1);
  });

  test("a bounce after the card hold lapsed charges the card fresh — still with the fee", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    const holdId = (await row(sessionId)).stripe_payment_intent_id;
    await settle(sessionId);
    mockPIs[holdId].status = "canceled"; // 7 days passed
    const bankPi = Object.values(mockPIs).find((p) => p.metadata.type === "session_bank_payment");
    const before = mockCreated.length;
    const out = await acct.onBankVisitPayment({ ...bankPi }, "failed");
    expect(out.cardCharged).toBe(true);
    expect(mockCaptured.length).toBe(0);
    const fresh = mockCreated[before].args;
    expect(fresh.payment_method).toBe("pm_card_1");
    expect(fresh.amount).toBe(21782);
    expect(fresh.amount - fresh.application_fee_amount).toBe(17600);
    const s = await row(sessionId);
    expect(s.payment_status).toBe("paid");
    expect(s.stripe_payment_intent_id).not.toBe(holdId);
  });

  test("a bank that refuses outright settles on the card hold at once", async () => {
    mockSavedMethods = [BANK, DEBIT];
    mockBankStatus = "requires_action";
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    const r = await settle(sessionId);
    expect(r.captured).toBe(true);
    expect(mockCancelled.length).toBe(1); // the unusable bank PI can never complete later
    expect(mockCaptured.length).toBe(1);
    expect(mockCaptured[0].args.amount_to_capture).toBe(21120); // debit: no card fee
  });
});

describe("no bank, or the payer chose card", () => {
  test("no bank + credit card: the family pays the card fee, InPlace still nets its 20%", async () => {
    mockSavedMethods = [CREDIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    await settle(sessionId);
    expect(mockCaptured[0].args.amount_to_capture).toBe(21782);
    expect(mockCaptured[0].args.application_fee_amount).toBe(4182);
    const led = await db.prepare("SELECT platform_cents, card_fee_cents FROM ledger_entries WHERE session_id = ? AND kind = 'capture'").get(sessionId);
    expect(Number(led.platform_cents)).toBe(3520);
    expect(Number(led.card_fee_cents)).toBe(662);
  });

  test("no bank + debit card: no card fee", async () => {
    mockSavedMethods = [DEBIT];
    const { sessionId } = await visit();
    await acct.authorizeSessionPayment(sessionId);
    await settle(sessionId);
    expect(mockCaptured[0].args.amount_to_capture).toBe(21120);
  });

  test("a payer who chose card is never charged from the bank", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { sessionId } = await visit({ preference: "card" });
    await acct.authorizeSessionPayment(sessionId);
    await settle(sessionId);
    expect(mockCreated.length).toBe(1); // only the hold
    expect(mockCaptured[0].args.amount_to_capture).toBe(21782);
  });
});

describe("the payer's own setting", () => {
  test("status reports the bank as the default once one is linked", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { family } = await visit();
    const res = await h.request.get("/api/payments/family/status").set(h.auth(family.token));
    expect(res.status).toBe(200);
    expect(res.body.visitPay).toMatchObject({ paysWith: "bank", preference: "default", hasBank: true, cardFeeApplies: false });
  });

  test("card only: the card fee applies to a credit card", async () => {
    mockSavedMethods = [CREDIT];
    const { family } = await visit();
    const res = await h.request.get("/api/payments/family/status").set(h.auth(family.token));
    expect(res.body.visitPay).toMatchObject({ paysWith: "card", hasBank: false, cardFeeApplies: true });
  });

  test("only the payer can switch to card, and back", async () => {
    mockSavedMethods = [BANK, CREDIT];
    const { family } = await visit();
    let res = await h.request.put("/api/payments/family/visit-pay-preference").set(h.auth(family.token)).send({ preference: "card" });
    expect(res.status).toBe(200);
    res = await h.request.get("/api/payments/family/status").set(h.auth(family.token));
    expect(res.body.visitPay.paysWith).toBe("card");
    res = await h.request.put("/api/payments/family/visit-pay-preference").set(h.auth(family.token)).send({ preference: "bank" });
    expect(res.status).toBe(200);
    const u = await db.prepare("SELECT visit_pay_preference FROM users WHERE id = ?").get(family.user.id);
    expect(u.visit_pay_preference).toBeNull();
    res = await h.request.put("/api/payments/family/visit-pay-preference").set(h.auth(family.token)).send({ preference: "cash" });
    expect(res.status).toBe(400);
  });
});
