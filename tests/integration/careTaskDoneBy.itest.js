/**
 * v1.169.0 — change who gave a dose that's already checked off.
 *
 * Pete, 11/29: "the 'meds today' with the expand arrow to change who gave to mom doesn't go
 * anywhere." The sheet on a done dose sent a second check-off, which 409'd and changed nothing.
 * POST /occurrences/:id/done-by corrects WHO, and leaves status, time and note alone.
 */
const { startHarness, stopHarness } = require("./harness");

jest.setTimeout(180000);

const ROUTERS = { "/api/care-tasks": "../../src/routes/careTasks" };

let h, pete, daniel, outsider, recipientId, teamId, occId;

beforeAll(async () => {
  h = await startHarness({ routers: ROUTERS });
  pete = await h.createUser({ roles: ["family"], firstName: "Pete" });
  daniel = await h.createUser({ roles: ["family"], firstName: "Daniel" });
  outsider = await h.createUser({ roles: ["family"], firstName: "Nobody" });
  const t = await h.createCareTeam({ familyUserId: pete.user.id });
  recipientId = t.recipientId; teamId = t.teamId;
  await h.addTeamMember(teamId, daniel.user.id, "member");
});
afterAll(async () => { await stopHarness(h); });

const todayStr = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

describe("who gave it", () => {
  test("set up a dose", async () => {
    const res = await h.request.post("/api/care-tasks").set(h.auth(pete.token)).send({
      care_recipient_id: recipientId, title: "Afternoon Meds", task_type: "medication",
      recurrence: "daily", due_time: "16:00", start_date: todayStr(), assigned_user_id: pete.user.id,
    });
    expect(res.status).toBe(201);
    const today = await h.request.get("/api/care-tasks/today").set(h.auth(pete.token));
    occId = today.body.groups.find((g) => g.careRecipientId === recipientId).occurrences[0].id;
  });

  test("not checked off yet: nothing to correct", async () => {
    const res = await h.request.post(`/api/care-tasks/occurrences/${occId}/done-by`).set(h.auth(pete.token)).send({ completed_by_user_id: daniel.user.id });
    expect(res.status).toBe(409);
  });

  test("Pete checks it off with a note, then says Daniel gave it — status, time and note stay", async () => {
    const chk = await h.request.post(`/api/care-tasks/occurrences/${occId}/check`).set(h.auth(pete.token)).send({ status: "done", note: "With lunch" });
    expect(chk.status).toBe(200);
    const before = await h.db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occId);
    expect(before.completed_by_user_id).toBe(pete.user.id);

    const res = await h.request.post(`/api/care-tasks/occurrences/${occId}/done-by`).set(h.auth(pete.token)).send({ completed_by_user_id: daniel.user.id });
    expect(res.status).toBe(200);
    const after = await h.db.prepare("SELECT * FROM care_task_occurrences WHERE id = ?").get(occId);
    expect(after.completed_by_user_id).toBe(daniel.user.id);
    expect(after.completed_by_name).toBeNull();
    expect(after.status).toBe("done");
    expect(after.note).toBe("With lunch");
    expect(String(after.completed_at)).toBe(String(before.completed_at));
  });

  test("a name instead of a team member", async () => {
    const res = await h.request.post(`/api/care-tasks/occurrences/${occId}/done-by`).set(h.auth(pete.token)).send({ completed_by_name: "Aunt Jo" });
    expect(res.status).toBe(200);
    const after = await h.db.prepare("SELECT completed_by_user_id, completed_by_name FROM care_task_occurrences WHERE id = ?").get(occId);
    expect(after.completed_by_user_id).toBeNull();
    expect(after.completed_by_name).toBe("Aunt Jo");
  });

  test("an outsider cannot change it, and cannot be named as the giver", async () => {
    const a = await h.request.post(`/api/care-tasks/occurrences/${occId}/done-by`).set(h.auth(outsider.token)).send({ completed_by_user_id: outsider.user.id });
    expect(a.status).toBe(403);
    const b = await h.request.post(`/api/care-tasks/occurrences/${occId}/done-by`).set(h.auth(pete.token)).send({ completed_by_user_id: outsider.user.id });
    expect(b.status).toBe(400);
  });
});
