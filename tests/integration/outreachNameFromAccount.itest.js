/**
 * v1.174.1 — "Unknown sender" gets the name from her sign-up. Pete, 12/4: "it has their phone
 * number, but it keeps saying unknown sender. I would like the information from the sign-up to
 * populate if it matches the email address."
 *
 * What must hold: a nameless contact whose email (or phone) matches an account takes that
 * account's name; a contact with no email takes the account's; a name Pete typed is never
 * overwritten; no match changes nothing; and Pete can type a name himself.
 */
process.env.TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "itest-twilio-token";
jest.mock("../../src/utils/sms", () => ({ ...jest.requireActual("../../src/utils/sms"), outreachNumber: () => "+15405550100", sendSms: jest.fn(async () => ({ success: true, sid: "SM1", status: "queued" })) }));
jest.mock("../../src/routes/push", () => ({ notifyAdmins: jest.fn(async () => {}), sendPushToAdmins: jest.fn(async () => {}) }));

const { v4: uuid } = require("uuid");
const { startHarness, stopHarness } = require("./harness");
jest.setTimeout(180000);

let h, db, admin, kay;
beforeAll(async () => {
  h = await startHarness({ routers: { "/api/admin/outreach": "../../src/routes/outreach" } });
  db = h.db;
  admin = await h.createUser({ firstName: "Ad", lastName: "Min", isAdmin: true });
  await db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(admin.user.id);
  kay = await h.createUser({ firstName: "Kay", lastName: "Signup", role: "caregiver" });
  await db.prepare("UPDATE users SET phone = '(540) 555-0177' WHERE id = ?").run(kay.user.id);
});
afterAll(async () => { await stopHarness(h); });

const A = () => h.auth(admin.token);
const add = async (fields) => {
  const id = uuid();
  await db.prepare(`INSERT INTO outreach_contacts (id, first_name, last_name, phone, email, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, 'texted', NOW(), NOW())`)
    .run(id, fields.first || null, fields.last || null, fields.phone, fields.email || null);
  return id;
};
const row = (id) => db.prepare("SELECT first_name, last_name, email FROM outreach_contacts WHERE id = ?").get(id);
const kayEmail = () => db.prepare("SELECT LOWER(email) AS e FROM users WHERE id = ?").get(kay.user.id).then((r) => r.e);

test("matched by email: the list fills the name in", async () => {
  const id = await add({ phone: "+15405550101", email: (await kayEmail()).toUpperCase() });
  const r = await h.request.get("/api/admin/outreach").set(A());
  expect(r.status).toBe(200);
  const c = r.body.contacts.find((x) => x.id === id);
  expect(c).toMatchObject({ first_name: "Kay", last_name: "Signup", status: "joined" });
});

test("matched by phone, no email on the contact: name AND email come across (thread view)", async () => {
  const id = await add({ phone: "+15405550177" });
  const r = await h.request.get(`/api/admin/outreach/${id}/messages`).set(A());
  expect(r.status).toBe(200);
  expect(r.body.contact).toMatchObject({ first_name: "Kay", last_name: "Signup", email: await kayEmail() });
});

test("a name Pete typed is never overwritten", async () => {
  const id = await add({ phone: "+15405550102", first: "Kathy", email: await kayEmail() });
  await h.request.get("/api/admin/outreach").set(A());
  expect(await row(id)).toMatchObject({ first_name: "Kathy", last_name: null });
});

test("no account match: still nameless", async () => {
  const id = await add({ phone: "+15405550103", email: "nobody@example.com" });
  await h.request.get("/api/admin/outreach").set(A());
  expect(await row(id)).toMatchObject({ first_name: null, last_name: null, email: "nobody@example.com" });
});

test("Pete can type a name for someone who only texted in", async () => {
  const id = await add({ phone: "+15405550104" });
  const r = await h.request.patch(`/api/admin/outreach/${id}`).set(A()).send({ first_name: "Doris", last_name: "Text" });
  expect(r.status).toBe(200);
  expect(r.body.contact).toMatchObject({ first_name: "Doris", last_name: "Text" });
});
