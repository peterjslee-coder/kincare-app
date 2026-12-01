// v1.105.40 — the app-icon badge.
//
// Pete: "notification on the app icon when there are unread events that need attention.
// For instance, if Sara needs to approve reimbursements."
//
// The plumbing is trivial. The DEFINITION is the product, and it is the only thing here
// worth testing hard: a badge that counts everything sits at 47 forever and teaches people
// to ignore it — along with the push notifications attached to it. So the count means
// "you, specifically, are the blocker", and these tests pin that.

const { code } = require("./helpers/source");
const { attentionCountFor } = require("../src/utils/attention");

// Stub shaped like DatabaseWrapper: db.prepare(sql).get(...) / .all(...). Routes by matching
// the SQL, so each test reads as "this is what's in the database".
//
// v1.105.129 — the counting queries became row queries: the card needs the items, and a
// second set of queries beside these is exactly how the icon and the card come to disagree.
// So the counts here are `rows.length`, and this stub hands back that many rows.
function rows(n, row) {
  return Array.from({ length: n }, (_, i) => ({ id: `${row.id || "row"}-${i}`, ...row }));
}

function fakeDb(counts) {
  return {
    prepare(sql) {
      const norm = sql.replace(/\s+/g, " ");
      return {
        async get() {
          // v1.112.0 — a verified person: the identity gate is not what these tests measure.
          if (norm.includes("id_gate_grace_until")) return { is_admin: 0, is_demo: 0, id_gate_grace_until: null };
          if (norm.includes("FROM messages")) return { count: counts.messages ?? 0 };
          return { count: 0 };
        },
        async all() {
          if (norm.includes("FROM verified_documents")) return [{ status: "approved", is_verified: 1 }];
          // v1.119.1 — the approved-row nudges are soft and covered by the integration suite.
          if (norm.includes("FROM reimbursements") && norm.includes("r.status = 'approved'")) return [];
          if (norm.includes("FROM reimbursements")) {
            return rows(counts.reimbursements ?? 0, { id: "r", amount: 12.5, description: "Groceries" });
          }
          if (norm.includes("FROM time_proposals")) {
            return rows(counts.timeOffers ?? 0, { id: "tp", session_id: "s1" });
          }
          if (norm.includes("FROM time_change_proposals")) {
            return rows(counts.timeChanges ?? 0, { id: "tcp", session_id: "s1", proposed_by: "caregiver" });
          }
          if (norm.includes("FROM care_task_occurrences")) {
            return rows(counts.careTasks ?? 0, { id: "occ", title: "Evening meds" });
          }
          return [];
        },
      };
    },
  };
}

describe("the count means: you are the blocker", () => {
  test("Sara's case — one reimbursement waiting on her approval", () => {
    // The example Pete opened with.
    return attentionCountFor(fakeDb({ reimbursements: 1 }), "sara").then((r) => {
      expect(r.total).toBe(1);
      expect(r.reimbursements).toBe(1);
    });
  });

  // v1.105.105 — CHANGED DELIBERATELY. The total used to include unread messages. Pete,
  // 917f3787: five of them showed in the "Needs you" tile and "should not" — he wanted them
  // "over the message pill", where app.js already puts them. Counting correspondence made the
  // badge a number about mail rather than about decisions, against this file's own definition:
  // a number here means YOU are the blocker. Reading a message blocks nobody.
  //
  // `messages` is still REPORTED. Only the total changed, because the card and the app icon
  // both read `total` and must agree.
  test("it sums the things waiting on a decision, and reports the rest", async () => {
    const r = await attentionCountFor(
      fakeDb({ reimbursements: 2, timeChanges: 1, careTasks: 3, messages: 4 }), "pete"
    );
    expect(r.total).toBe(6);                    // 2 + 1 + 3 — NOT the 4 unread
    expect(r).toEqual({
      // v1.105.145 — `approvals` joined the payload: somebody who signed up and cannot get in
      // is the purest case of "you are the blocker". Zero here: this stub's user is not admin.
      // v1.105.177 — `safetyFlags` joined it for the same reason: a suspected-abuse report
      // nobody has reviewed is the definition at the top of that file. Zero here for the same
      // reason approvals is: this stub's user is not an admin.
      // v1.109.4 — `emptyWeeks` joined it as the first SOFT count. It is reported and
      // deliberately NOT added to `total`: an empty calendar is a nudge, and the definition
      // at the top of that file is "you, specifically, are the blocker".
      // v1.109.9 — `cancelFees`: a late-cancellation fee the family has 24 hours to question.
      // Counted (it charges their card if nobody answers); zero here, this stub has none.
      total: 6, reimbursements: 2, timeChanges: 1, timeChangeSessionId: "s1", careTasks: 3,
      approvals: 0, bgCheckRequests: 0, safetyFlags: 0, financialConcerns: 0, messages: 4, emptyWeeks: 0, paymentChecks: 0, unpaidReimbursements: 0, cancelFees: 0,
      // v1.112.0 — "Verify your ID by <date>" for someone in the identity gate's grace period.
      // Zero here: this stub's user is verified.
      identity: 0,
      medUncovered: 0,
      seriesChanges: 0,
      // v1.117.0 — a declined card hold the family can retry. Zero here: none.
      holdDeclined: 0,
      checkinOverdue: 0, // v1.128.0
      dropInConsents: 0, // v1.156.1
      coverageGaps: 0, // v1.171.0
    });
  });

  test("unread messages alone leave the badge dark", async () => {
    const r = await attentionCountFor(fakeDb({ messages: 12 }), "pete");
    expect(r.messages).toBe(12);
    expect(r.total).toBe(0);
  });

  test("nothing waiting is zero, not null or undefined", async () => {
    // The difference matters: clearAppBadge() vs setAppBadge(undefined).
    const r = await attentionCountFor(fakeDb({}), "pete");
    expect(r.total).toBe(0);
  });

  test("no user id is zero, not a crash", async () => {
    expect((await attentionCountFor(fakeDb({ messages: 5 }), null)).total).toBe(0);
  });

  test("every query fails soft — a badge must never break a push send", async () => {
    const brokenDb = { prepare: () => ({
      get: async () => { throw new Error("db down"); },
      all: async () => { throw new Error("db down"); },
    }) };
    const r = await attentionCountFor(brokenDb, "pete");
    expect(r.total).toBe(0);
    expect(r).toEqual({ total: 0, reimbursements: 0, timeChanges: 0, timeChangeSessionId: null, careTasks: 0, approvals: 0, bgCheckRequests: 0, safetyFlags: 0, financialConcerns: 0, messages: 0, emptyWeeks: 0, paymentChecks: 0, unpaidReimbursements: 0, cancelFees: 0, identity: 0, holdDeclined: 0, checkinOverdue: 0, medUncovered: 0, seriesChanges: 0, dropInConsents: 0, coverageGaps: 0 });
  });
});

describe("what the count deliberately EXCLUDES", () => {
  const util = code("src/utils/attention.js");

  test("it does not count the activity feed", () => {
    // "What happened while I was away" is the Activity card's job. Counting it is how a
    // badge becomes wallpaper.
    expect(util).not.toMatch(/FROM activity_feed/);
    expect(util).not.toMatch(/FROM notifications/);
  });

  test("it does not count family visits or notes others added", () => {
    expect(util).not.toMatch(/FROM family_visits/);
    expect(util).not.toMatch(/FROM recipient_notes/);
  });

  test("your own actions never badge you", () => {
    // A reimbursement you submitted, a message you sent — not your move.
    expect(util).toMatch(/r\.payee_user_id IS DISTINCT FROM \?/);
    expect(util).toMatch(/m\.sender_id IS DISTINCT FROM \?/);
  });

  test("an unassigned care task badges nobody", () => {
    // It belongs to the team, not to one person. Badging everyone for it is noise.
    // v1.105.191 — tonight's person (occurrence) wins over the task's default; still never everyone.
    expect(util).toMatch(/COALESCE\(occ\.assigned_user_id, t\.assigned_user_id\) = \?/);
  });

  test("an expired time proposal doesn't count — there's nothing left to do", () => {
    expect(util).toMatch(/tp\.expires_at IS NULL OR tp\.expires_at > NOW\(\)/);
  });
});

describe("the number reaches the icon by every route we have", () => {
  const push = code("src/routes/push.js");
  const apns = code("src/utils/apns.js");
  const sw = code("public/sw.js");
  const utils = code("public/js/utils.js");

  test("every push carries the recipient's CURRENT total", () => {
    // A push always means something changed, so it's the natural moment to correct the
    // number — in either direction.
    expect(push).toMatch(/badgeCount = \(await attentionCountFor\(db, userId\)\)\.total/);
    expect(push).toMatch(/badgeCount,/);
  });

  test("badgeCount is not confused with the existing `badge` icon field", () => {
    // `badge` in a web-push payload is the monochrome ICON. Collapsing the two would set
    // the app-icon count to a PNG path.
    expect(push).toMatch(/badge: "\/icons\/icon-maskable-96\.png"/);
    expect(push).toMatch(/badgeCount/);
  });

  test("iOS gets it as aps.badge, and only when it's a real number", () => {
    expect(apns).toMatch(/Number\.isFinite\(payload\.badgeCount\) \? \{ badge: payload\.badgeCount \} : \{\}/);
  });

  test("the installed PWA sets it from the push, and clears at zero", () => {
    expect(sw).toMatch(/setAppBadge\(n\)/);
    expect(sw).toMatch(/clearAppBadge\(\)/);
  });

  test("coming back to the app re-asks the server", () => {
    // The thing people actually notice is a badge that won't clear after they've dealt
    // with it. Visibility is exactly when that would be on screen.
    expect(utils).toMatch(/const refreshAppBadge/);
    expect(utils).toMatch(/apiFetch\('\/api\/push\/attention'\)/);
    expect(utils).toMatch(/document\.visibilityState === 'visible'/);
  });

  test("the server is asked even where the browser can't draw a badge", () => {
    // v1.105.43 — the other half of the 78. This used to bail on its first line unless
    // navigator.setAppBadge existed, and iOS WKWebView has no Badging API at all. Inside
    // the native app it therefore never called the endpoint, so the server never learned
    // the app was open and the correction never fired. The fetch must come FIRST; only
    // the local setAppBadge is allowed to be conditional.
    const fn = utils.slice(utils.indexOf("const refreshAppBadge"), utils.indexOf("const checkPushHealth"));
    expect(fn.indexOf("apiFetch('/api/push/attention')"))
      .toBeLessThan(fn.indexOf("typeof navigator.setAppBadge !== 'function'"));
    // ...and the listener can't be gated on it either.
    expect(fn).toMatch(/if \(typeof document !== 'undefined'\) \{/);
    expect(fn).toMatch(/document\.addEventListener\('resume'/); // Capacitor foreground
  });

  test("it is inert where badging isn't supported, rather than throwing", () => {
    // A plain browser tab, or an older WebView, has no setAppBadge at all.
    expect(utils).toMatch(/typeof navigator\.setAppBadge !== 'function'\) return;/);
    expect(sw).toMatch(/typeof self\.navigator\?\.setAppBadge === 'function'/);
  });

  test("the endpoint declines to answer rather than asserting zero", () => {
    // v1.105.60 — INVERTED. This used to read "the endpoint answers zero rather than failing
    // the caller", and it was pinning a bug in place.
    //
    // "A badge is a convenience, never fail the caller over it" is right about the caller and
    // wrong about the number. 200 {total: 0} does not decline to answer — it answers "nothing
    // needs you". AttentionCard renders that as caught-up and refreshAppBadge CLEARS the icon,
    // so an internal error erased a correct badge that was flagging an overdue care task, and
    // the card that would have itemised it agreed that all was well. That is precisely the
    // failure this suite's own v1.105.42 note is about, arriving by a different door.
    //
    // Both callers already handle a non-OK response by leaving the existing badge alone, which
    // is the behaviour we actually wanted all along: on error, change nothing.
    //
    // The slice boundary was wrong too: "async function syncBadgeToDevices" moved to
    // utils/badgeSync.js in v1.105.44, so indexOf returned -1 and this "endpoint" was really
    // everything from the route to the end of the file. Bounds-checked now.
    const start = push.indexOf('router.get("/attention"');
    const end = push.indexOf("const { syncBadgeToDevices } = require", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const endpoint = push.slice(start, end);

    expect(endpoint).toMatch(/res\.status\(500\)/);
    expect(endpoint).not.toMatch(/res\.json\(\{ total: 0/);
  });
});

// ─── v1.105.42 — the 78 ───
//
// Pete sent a screenshot of a red 78 on the icon: "I don't know how to clear any of them
// and I don't know what they are." Every test above passed the whole time, because they
// run against a fake db — and a fake db cannot tell you that a WHERE clause is always
// true. The behavioural proof now lives in tests/integration/attention.itest.js; what
// belongs here is the SHAPE of the fixes, so none of them can be quietly undone.
describe("the count has to be clearable, or it is just wallpaper", () => {
  const util = code("src/utils/attention.js");

  test("unread is decided by last_read_at, not by the flag the app never sets", () => {
    // `messages.is_read` is only ever written for LEGACY direct messages — every UPDATE
    // that touches it ends `AND conversation_id IS NULL`. Joined against
    // conversation_members, `is_read = 0` was vacuously true, so the badge counted every
    // message ever sent in every conversation he belonged to. Forever.
    expect(util).toMatch(/m\.created_at > COALESCE\(cm\.last_read_at/);
    expect(util).not.toMatch(/COALESCE\(m\.is_read, 0\) = 0/);
  });

  test("it counts only what you could actually reach and clear", () => {
    expect(util).toMatch(/cm\.archived_at IS NULL/);   // out of sight → out of count
    expect(util).toMatch(/cm\.deleted_at IS NULL/);
    expect(util).toMatch(/kindred@yourinplace\.com/);  // read in Kindred chat instead
    expect(util).toMatch(/t\.is_active = 1/);          // orphaned occurrences of a paused
                                                       // or deleted task
  });

  test("it is the same definition the in-app unread count uses", () => {
    // The v1.105.40 promise was that the icon, the push payload and the in-app count can
    // never disagree. That only holds if they run the same query.
    const conversations = code("src/routes/messages.js");
    for (const clause of [/created_at > COALESCE/, /kindred@yourinplace\.com/]) {
      expect(util).toMatch(clause);
      expect(conversations).toMatch(clause);
    }
  });
});

describe("opening the app corrects the icon, without waiting for a native build", () => {
  const push = code("src/routes/push.js");
  const apns = code("src/utils/apns.js");
  const db = code("src/models/database.js");

  test("there is a silent, badge-only APNs send", () => {
    // Nothing but `badge` in the aps dictionary: no alert, no sound, no body — so iOS
    // redraws the icon and displays nothing.
    expect(apns).toMatch(/function sendApnsBadge/);
    expect(apns).toMatch(/aps: \{ badge: Math\.max\(0, Number\(count\) \|\| 0\) \}/);
  });

  test("it is NOT a background push — this app can't receive those", () => {
    // v1.105.43. Sent as `content-available: 1` / push-type background, it did nothing at
    // all: iOS drops background notifications unless the app declares UIBackgroundModes →
    // remote-notification, and InPlace's Info.plist has no UIBackgroundModes key (only
    // aps-environment, in App.entitlements). APNs answered 200 the whole time, because 200
    // means queued, not shown. Pete's badge sat at 78 through all of v1.105.42.
    const fn = apns.slice(apns.indexOf("function sendApnsBadge"));
    expect(fn).not.toMatch(/content-available/);
    expect(fn).not.toMatch(/"apns-push-type": "background"/);
    expect(fn).toMatch(/"apns-push-type": "alert"/);
    expect(fn).toMatch(/"apns-priority": "10"/);

    // And the reason holds: if someone adds the background mode later, this test should
    // be the thing that makes them reconsider rather than a silent regression.
    const plist = require("fs").readFileSync(
      require("path").join(__dirname, "..", "ios/App/App/Info.plist"), "utf8");
    // calls-native (1.3) adds UIBackgroundModes for calling (audio, voip). Neither of those
    // lets a background push through; `remote-notification` is the one that would, and it
    // must still be absent — the badge push stays an alert push.
    expect(plist).not.toMatch(/<string>remote-notification<\/string>/);
  });

  test("badges recorded by v1.105.42 are forgotten, or the first real push is suppressed", () => {
    expect(db).toMatch(/id: "019_reset_last_badge"/);
    expect(db).toMatch(/UPDATE push_subscriptions SET last_badge = NULL/);
  });

  test("it fires when the app asks for its count", () => {
    // GET /api/push/attention is already called on launch and on every return to the
    // foreground, so that is the moment we know the app is open and can correct the icon.
    expect(push).toMatch(/syncBadgeToDevices\(db, req\.user\.id, counts\.total\)/);
  });

  test("answering the caller never waits on Apple", () => {
    const endpoint = push.slice(push.indexOf('router.get("/attention"'), push.indexOf("async function syncBadgeToDevices"));
    expect(endpoint.indexOf("res.json(counts)")).toBeLessThan(endpoint.indexOf("syncBadgeToDevices"));
    expect(endpoint).toMatch(/syncBadgeToDevices\([^)]*\)\.catch\(\(\) => \{\}\)/);
  });

  test("it only sends when the number actually changed", () => {
    // v1.105.44 — syncBadgeToDevices lives in utils/badgeSync.js now, because tying the
    // correction to one endpoint is what left the icon stuck. Behaviour is covered in
    // tests/badgeSync.test.js; the migration it depends on is pinned here.
    const sync = code("src/utils/badgeSync.js");
    expect(sync).toMatch(/if \(sub\.last_badge === n\) continue;/);
    expect(sync).toMatch(/UPDATE push_subscriptions SET last_badge = \? WHERE id = \?/);
    expect(db).toMatch(/id: "018_push_last_badge"/);
    expect(db).toMatch(/ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_badge INTEGER/);
  });

  test("a real notification records the badge it just set, so the corrector stays quiet", () => {
    expect(push).toMatch(/last_success_at = NOW\(\), last_badge = \? WHERE id = \?/);
  });

  test("web-push subscriptions are left alone — the service worker already handles them", () => {
    const sync = code("src/utils/badgeSync.js");
    expect(sync).toMatch(/subObj\.type !== "native" \|\| subObj\.platform !== "ios"\) continue;/);
  });

  test("a dead token is pruned, and nothing else escapes", () => {
    const sync = code("src/utils/badgeSync.js");
    expect(sync).toMatch(/statusCode === 410/);
    expect(sync).toMatch(/DELETE FROM push_subscriptions WHERE id = \?/);
  });
});

describe("the number says what it is made of", () => {
  const card = code("public/js/components/AttentionCard.js");
  const dash = code("public/js/components/Dashboard.js");

  test("the card reads the same source the icon does", () => {
    // "I don't know what they are" survives fixing the count. A badge with no list behind
    // it is a number you can only ignore.
    //
    // v1.105.129 — the card reads /attention/items and the icon reads /attention. Different
    // endpoints, ONE function behind both (attentionItemsFor), so they cannot disagree —
    // which is the property this test is really about.
    expect(card).toMatch(/apiFetch\('\/api\/push\/attention\/items'\)/);
    const push = code("src/routes/push.js");
    expect(push).toMatch(/attentionItemsFor\(db, req\.user\.id\)/);
    expect(code("src/utils/attention.js"))
      .toMatch(/const \{ items, \.\.\.counts \} = await attentionItemsFor\(db, userId\);/);
  });

  test("every category in the total is an item, and every item goes where you clear it", () => {
    // v1.105.105 — 'messages' left this list with the total; see above.
    const util = code("src/utils/attention.js");
    for (const kind of ["reimbursement", "timeChange", "careTask"]) {
      expect(util).toMatch(new RegExp(`kind: "${kind}"`));
    }
    // v1.121.0 — through lovedOneRoute, so a reimbursement opens on the loved one's page.
    expect(card).toMatch(/if \(onNavigate\) onNavigate\(typeof lovedOneRoute === 'function' \? lovedOneRoute\(item\.page, item\.focus\) : item\.page\)/);
  });

  test("nothing waiting draws nothing at all", () => {
    // The dashboard is crowded — his word — and "you're all caught up" is decoration.
    // v1.109.4 — soft nudges joined the card, so "nothing" now means none of the three.
    expect(card).toMatch(/if \(!visible\.length && !nudges\.length && !doneIds\.length\) return null;/);
    // And the number stays a count of blockers: a nudge in the total is the 78-on-the-icon
    // problem coming back through the card.
    expect(card).toMatch(/const visible = items\.filter\(\(i\) => !i\.soft\)/);
    expect(card).toMatch(/Needs you \(\{visible\.length\}\)/);
  });

  test("it refreshes on return, like the badge does", () => {
    expect(card).toMatch(/visibilitychange/);
    expect(card).toMatch(/removeEventListener\('visibilitychange'/);
  });

  test("it is on the dashboard, guarded so a missing component can't white-screen it", () => {
    expect(dash).toMatch(/typeof AttentionCard !== 'undefined' && <AttentionCard onNavigate=\{onNavigate\} \/>/);
  });

  test("it is in the bundle — an unbundled component is an undefined one", () => {
    expect(code("scripts/build-client.js")).toMatch(/js\/components\/AttentionCard\.js/);
  });
});
