/**
 * v1.171.0 — back-to-back visits stay covered (feedback 43f7c9a6; mockup approved 12/1).
 *
 * Tina 9–5, Kay 5–9, both for Betty, a few days out. Tina asks to end at 3. Pete accepts, and
 * (ticked by default) Kay is asked to start at 3. Kay can say yes or no, never "cancel"; a no
 * leaves Pete a Needs-you card for 3–5 until a visit covers it or he says the family will.
 */
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_integration_fake";

jest.mock("stripe", () => jest.fn(() => ({
  paymentIntents: {
    create: jest.fn(async (args) => ({ id: `pi_cv_${Math.random().toString(36).slice(2, 8)}`, status: "requires_capture", amount: args.amount })),
    retrieve: jest.fn(async (id) => ({ id, status: "requires_capture" })),
    capture: jest.fn(), cancel: jest.fn(async (id) => ({ id, status: "canceled" })),
  },
  paymentMethods: { list: jest.fn(async () => ({ data: [] })) },
})));

const { v4: uuid } = require("uuid");
const { startHarness, stopHarness } = require("./harness");
const { getNowInZone } = require("../../src/utils/timezone");

jest.setTimeout(180000);

const TZ = "America/New_York";
let h, db, attention;
const pushes = [];

beforeAll(async () => {
  const push = require("../../src/routes/push");
  push.sendPushToUser = async (userId, payload) => { pushes.push({ userId, type: payload?.data?.type, body: payload?.body }); return { sent: 1 }; };
  h = await startHarness({ routers: { "/api/sessions": "../../src/routes/sessions", "/api/push": "../../src/routes/push" } });
  db = h.db;
  attention = require("../../src/utils/attention");
});
afterAll(async () => { await stopHarness(h); });
beforeEach(() => { pushes.length = 0; });

function dayAhead(n) {
  const d = new Date(getNowInZone(TZ).getTime() + n * 86400000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function caregiver(first) {
  const u = await h.createUser({ roles: ["caregiver"], firstName: first });
  const profileId = uuid();
  await db.prepare(`INSERT INTO caregiver_profiles (id, user_id, hourly_rate, rate_daytime, is_background_checked, identity_verified, created_at)
    VALUES (?, ?, 23, 23, 1, 1, NOW())`).run(profileId, u.user.id);
  return { ...u, profileId };
}

async function visit(recipientId, familyId, cg, date, time, hours) {
  const sid = uuid();
  await db.prepare(`INSERT INTO care_sessions (id, care_recipient_id, family_user_id, caregiver_id, service_type, status,
      scheduled_date, scheduled_time, duration_hours, proposed_rate, agreed_rate, estimated_cost, created_at)
    VALUES (?, ?, ?, ?, 'companionship', 'confirmed', ?, ?, ?, 23, 23, ?, NOW())`)
    .run(sid, recipientId, familyId, cg.profileId, date, time, hours, 23 * hours);
  return sid;
}

async function setup(daysOut = 3) {
  const pete = await h.createUser({ firstName: "Pete", lastName: "Fam" });
  const { recipientId } = await h.createCareTeam({ familyUserId: pete.user.id });
  await db.prepare("UPDATE care_recipients SET timezone = ?, first_name = 'Betty' WHERE id = ?").run(TZ, recipientId);
  const tina = await caregiver("Tina");
  const kay = await caregiver("Kay");
  const date = dayAhead(daysOut);
  const tinaSid = await visit(recipientId, pete.user.id, tina, date, "09:00", 8);
  const kaySid = await visit(recipientId, pete.user.id, kay, date, "17:00", 4);
  return { pete, tina, kay, recipientId, date, tinaSid, kaySid };
}

const S = (r, u) => r.set(h.auth(u.token));
const row = (sid) => db.prepare("SELECT * FROM care_sessions WHERE id = ?").get(sid);

async function tinaAsksToEndAt3(w) {
  const r = await S(h.request.post(`/api/sessions/${w.tinaSid}/propose-time-change`), w.tina).send({ proposedTime: "09:00", proposedDuration: 6 });
  expect(r.status).toBe(200);
  return r.body.proposal.id;
}

describe("coverage ask", () => {
  test("pure: the gap after, the gap before, and what isn't back-to-back", () => {
    const C = require("../../src/utils/coverage");
    const tina = { id: "t", scheduled_time: "09:00", duration_hours: 8, caregiver_id: "T" };
    const kay = { id: "k", scheduled_time: "17:00", duration_hours: 4, caregiver_id: "K", caregiver_first: "Kay" };
    const earlier = C.gapsFor(tina, { original_time: "09:00", original_duration: 8, proposed_time: "09:00", proposed_duration: 6 }, [kay]);
    expect(earlier).toEqual([expect.objectContaining({ side: "after", gapStart: "15:00", gapEnd: "17:00", ask: { time: "15:00", duration: 6 } })]);
    // Kay starting later leaves a gap after Tina: Tina is asked to stay.
    const later = C.gapsFor(kay, { original_time: "17:00", original_duration: 4, proposed_time: "18:00", proposed_duration: 3 },
      [{ ...tina, caregiver_first: "Tina" }]);
    expect(later).toEqual([expect.objectContaining({ side: "before", gapStart: "17:00", gapEnd: "18:00", ask: { time: "09:00", duration: 9 } })]);
    // Ending LATER opens no gap; a neighbour an hour away isn't back-to-back; the same caregiver isn't asked.
    expect(C.gapsFor(tina, { original_time: "09:00", original_duration: 8, proposed_time: "09:00", proposed_duration: 9 }, [kay])).toEqual([]);
    expect(C.gapsFor(tina, { original_time: "09:00", original_duration: 8, proposed_time: "09:00", proposed_duration: 6 }, [{ ...kay, scheduled_time: "18:00" }])).toEqual([]);
    expect(C.gapsFor(tina, { original_time: "09:00", original_duration: 8, proposed_time: "09:00", proposed_duration: 6 }, [{ ...kay, caregiver_id: "T" }])).toEqual([]);
    expect(C.gapsFor(tina, { original_time: "09:00", original_duration: 8, proposed_time: "09:00", proposed_duration: 6, dateMoved: true }, [kay])).toEqual([]);
  });

  test("Pete sees the gap and the offer; accepting asks Kay; Kay says yes; covered", async () => {
    const w = await setup();
    const pid = await tinaAsksToEndAt3(w);
    // The review shows the gap.
    const view = await S(h.request.get(`/api/sessions/${w.tinaSid}/time-change`), w.pete);
    expect(view.body.coverage).toEqual([expect.objectContaining({
      side: "after", firstName: "Kay", gapStart: "15:00", gapEnd: "17:00", askTime: "15:00", askEnd: "21:00", nowTime: "17:00", nowEnd: "21:00",
    })]);
    // Tina doesn't get Pete's preview.
    expect((await S(h.request.get(`/api/sessions/${w.tinaSid}/time-change`), w.tina)).body.coverage).toEqual([]);
    // Needs-you says what Accept will also do.
    const card = (await attention.attentionItemsFor(db, w.pete.user.id)).items.find((i) => i.kind === "timeChange" && i.id === pid);
    expect(card.note).toMatch(/also asks Kay to start at 3:00 PM so Betty isn't alone/);

    const acc = await S(h.request.put(`/api/sessions/${w.tinaSid}/time-change/${pid}/respond`), w.pete).send({ action: "accept" });
    expect(acc.status).toBe(200);
    expect(acc.body.coverageAsked).toEqual([expect.objectContaining({ firstName: "Kay", askTime: "15:00", askDuration: 6 })]);
    expect((await row(w.tinaSid)).duration_hours).toBe(6);

    // Kay's visit has a pending family change, marked coverage, with no fee.
    const k = await row(w.kaySid);
    const ask = await db.prepare("SELECT * FROM time_change_proposals WHERE id = ?").get(k.pending_time_change_id);
    expect(ask).toMatchObject({ proposed_by: "family", proposed_by_user_id: w.pete.user.id, proposed_time: "15:00", coverage_for_session_id: w.tinaSid, coverage_gap_start: "15:00", coverage_gap_end: "17:00" });
    expect(Number(ask.proposed_duration)).toBe(6);
    expect(Number(ask.cancel_fee_hours)).toBe(0);
    expect(ask.reason).toMatch(/Tina is now leaving at 3:00 PM/);
    const push = pushes.find((p) => p.userId === w.kay.user.id && p.type === "time_change");
    expect(push.body).toMatch(/^Can you start earlier for Betty/);
    // Pete waits on her (soft row), not on himself.
    const att = await attention.attentionItemsFor(db, w.pete.user.id);
    expect(att.items.some((i) => i.kind === "timeChangeSent" && i.sessionId === w.kaySid)).toBe(true);

    // Kay can't answer by cancelling.
    const no = await S(h.request.put(`/api/sessions/${w.kaySid}/time-change/${ask.id}/respond`), w.kay).send({ action: "cancel_with_review" });
    expect(no.status).toBe(400);
    expect(no.body.code).toBe("COVERAGE_YES_NO");
    expect((await row(w.kaySid)).status).toBe("confirmed");

    const yes = await S(h.request.put(`/api/sessions/${w.kaySid}/time-change/${ask.id}/respond`), w.kay).send({ action: "accept" });
    expect(yes.status).toBe(200);
    expect(yes.body.coverageAsked).toEqual([]); // a caregiver accepting never chains another ask
    const k2 = await row(w.kaySid);
    expect(k2).toMatchObject({ scheduled_time: "15:00", pending_time_change_id: null });
    expect(Number(k2.estimated_cost)).toBe(138); // same $23/hr, 6 hours
    expect((await attention.attentionItemsFor(db, w.pete.user.id)).items.some((i) => i.kind === "coverageGap")).toBe(false);
  });

  test("unticked: Accept leaves the gap and asks no one", async () => {
    const w = await setup();
    const pid = await tinaAsksToEndAt3(w);
    const acc = await S(h.request.put(`/api/sessions/${w.tinaSid}/time-change/${pid}/respond`), w.pete).send({ action: "accept", askNeighbor: false });
    expect(acc.body.coverageAsked).toEqual([]);
    expect((await row(w.kaySid)).pending_time_change_id).toBeNull();
  });

  test("Kay says no: a gap card for Pete until a visit covers it", async () => {
    const w = await setup();
    const pid = await tinaAsksToEndAt3(w);
    await S(h.request.put(`/api/sessions/${w.tinaSid}/time-change/${pid}/respond`), w.pete).send({ action: "accept" });
    const askId = (await row(w.kaySid)).pending_time_change_id;
    const no = await S(h.request.put(`/api/sessions/${w.kaySid}/time-change/${askId}/respond`), w.kay).send({ action: "reject" });
    expect(no.status).toBe(200);
    expect(await row(w.kaySid)).toMatchObject({ status: "confirmed", scheduled_time: "17:00" });

    let att = await attention.attentionItemsFor(db, w.pete.user.id);
    const gap = att.items.find((i) => i.kind === "coverageGap");
    expect(gap.title).toMatch(/^Kay can't change\. Betty is alone 3:00 PM–5:00 PM/);
    expect(gap.requestCare).toEqual({ date: w.date, start: "15:00", end: "17:00", recipientId: w.recipientId });
    expect(gap.dismiss.label).toBe("Family will cover");
    expect(att.coverageGaps).toBe(1);
    // Kay never sees it.
    expect((await attention.attentionItemsFor(db, w.kay.user.id)).items.some((i) => i.kind === "coverageGap")).toBe(false);

    // A request posted for 3–5 covers it: the card goes by itself.
    const reqId = uuid();
    await db.prepare(`INSERT INTO care_sessions (id, care_recipient_id, family_user_id, service_type, status, scheduled_date, scheduled_time, duration_hours, created_at)
      VALUES (?, ?, ?, 'companionship', 'open', ?, '15:00', 2, NOW())`).run(reqId, w.recipientId, w.pete.user.id, w.date);
    att = await attention.attentionItemsFor(db, w.pete.user.id);
    expect(att.items.some((i) => i.kind === "coverageGap")).toBe(false);
    // Cancel that request and the gap is back.
    await db.prepare("UPDATE care_sessions SET status = 'cancelled' WHERE id = ?").run(reqId);
    expect((await attention.attentionItemsFor(db, w.pete.user.id)).items.some((i) => i.kind === "coverageGap")).toBe(true);
  });

  test("\"Family will cover\" clears it; Kay can't clear it for him", async () => {
    const w = await setup();
    const pid = await tinaAsksToEndAt3(w);
    await S(h.request.put(`/api/sessions/${w.tinaSid}/time-change/${pid}/respond`), w.pete).send({ action: "accept" });
    const askId = (await row(w.kaySid)).pending_time_change_id;
    await S(h.request.put(`/api/sessions/${w.kaySid}/time-change/${askId}/respond`), w.kay).send({ action: "reject" });
    const path = `/api/sessions/${w.kaySid}/time-change/${askId}/coverage-gap/close`;
    expect((await S(h.request.put(path), w.kay).send({})).status).toBe(404);
    const stranger = await h.createUser({ firstName: "Nobody" });
    expect((await S(h.request.put(path), stranger).send({})).status).toBe(404);
    expect((await S(h.request.put(path), w.pete).send({})).status).toBe(200);
    expect((await S(h.request.put(path), w.pete).send({})).status).toBe(409);
    expect((await attention.attentionItemsFor(db, w.pete.user.id)).items.some((i) => i.kind === "coverageGap")).toBe(false);
    // An ordinary (non-coverage) proposal has no gap to close.
    expect((await S(h.request.put(`/api/sessions/${w.tinaSid}/time-change/${pid}/coverage-gap/close`), w.pete).send({})).status).toBe(404);
  });

  test("the mirror: Kay starts later, Tina is asked to stay", async () => {
    const w = await setup();
    const r = await S(h.request.post(`/api/sessions/${w.kaySid}/propose-time-change`), w.kay).send({ proposedTime: "18:00", proposedDuration: 3 });
    const acc = await S(h.request.put(`/api/sessions/${w.kaySid}/time-change/${r.body.proposal.id}/respond`), w.pete).send({ action: "accept" });
    expect(acc.body.coverageAsked).toEqual([expect.objectContaining({ side: "before", firstName: "Tina", askTime: "09:00", askDuration: 9 })]);
    const ask = await db.prepare("SELECT * FROM time_change_proposals WHERE id = ?").get((await row(w.tinaSid)).pending_time_change_id);
    expect(ask.reason).toMatch(/Kay is now arriving at 6:00 PM/);
    expect(pushes.find((p) => p.userId === w.tina.user.id).body).toMatch(/^Can you stay later for Betty/);
  });
});
