// Every "Needs you" row goes somewhere that exists, and does something when it gets there.
// (v1.105.105)
//
// Pete, 917f3787: five unread messages showed in the tile and should not — "I wanted to show
// up as the notifications over the message pill" — while the one thing that DID need him,
// Julia's time-change request, "doesn't do anything. It is a dead end."
//
// The dead end was literal. The row's target page was 'sessions'. app.js has no such page, so
// renderPage fell through to its `return <Dashboard/>` default and re-rendered the screen he
// was already looking at. A page name that does not exist fails as a page name that does.
//
// The second half is the same silent-absence class as v1.105.72: `window.__pendingFocus` was
// SET in four places in app.js and READ in exactly one component. Every `session:<id>` focus —
// including the ones a push tap writes — was discarded.

const fs = require("fs");
const path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const app = read("public/js/app.js");
const card = read("public/js/components/AttentionCard.js");
const attention = read("src/utils/attention.js");
const dashboard = read("public/js/components/Dashboard.js");
const hub = read("public/js/components/CaretakerHub.js");

/** Page names app.js actually renders, plus its documented fallback. */
const realPages = new Set(
  [...app.matchAll(/currentPage === '([a-z-]+)'/g)].map((m) => m[1])
);

// v1.105.129 — the page names moved to the SERVER, next to the query that finds each item
// (utils/attention.js). Same rule, one file over: a page name that does not exist fails as
// a page name that does.
describe("every row points at a page that exists", () => {
  const targets = [...attention.matchAll(/page: "([a-z-]+)"/g)].map((m) => m[1]);

  test("there are rows to check", () => {
    expect(targets.length).toBeGreaterThan(0);
  });

  test.each(targets)("'%s' is a page app.js renders", (page) => {
    expect(realPages.has(page)).toBe(true);
  });

  test("'sessions' — the one that broke — is confirmed NOT a page", () => {
    // Guards the test itself: if 'sessions' ever becomes real, this reminder can go.
    expect(realPages.has("sessions")).toBe(false);
  });
});

describe("unread messages are not in this tile", () => {
  test("no messages row", () => {
    expect(attention).not.toMatch(/kind: "message/);
  });

  test("and they are not in the total either", () => {
    // The card and the app icon both read `total`. Dropping the row but not the total would
    // leave the icon permanently higher than the list that is supposed to itemise it — the
    // one disagreement this card exists to prevent.
    // v1.105.177 — safety flags joined the sum. What this assertion is really about is that
    // MESSAGES are not in it, so it names the terms rather than pinning the line verbatim.
    expect(attention).toMatch(/total: reimbursementRows\.length \+ timeChanges \+ taskRows\.length \+ approvalRows\.length/);
    // v1.117.0 — declined card holds; v1.120.1 — approved reimbursements still to pay.
    expect(attention).toMatch(/\+ safetyRows\.length( \+ holdDeclinedRows\.length)?(\s*\+ unpaidRows\.length)?(\s*\+ checkinOverdueRows\.length)?( \+ medUncoveredRows\.length)?( \+ seriesChangeRows\.length)?( \+ dropInRows\.length)?( \+ gapRows\.length)?,/);
    // And the sum never names messages, wherever its terms are wrapped.
    const sum = attention.slice(attention.indexOf("total: reimbursementRows"), attention.indexOf("cancelFees: cancelFeeRows.length"));
    expect(sum).not.toMatch(/message/i);
  });

  test("the count is still reported, just not counted", () => {
    expect(attention).toMatch(/^\s+messages,$/m);
  });

  test("the message pill still carries them", () => {
    expect(app).toMatch(/item\.id === 'messages' && unreadMsgCount > 0/);
  });
});

describe("the time-change row opens the actual visit", () => {
  test("the server says which visit", () => {
    // v1.105.129 — no longer a separate id lookup. The row IS the answer: each item carries
    // its own `focus`, so there is no second query to fall out of step with the first.
    expect(attention).toMatch(/focus: `session:\$\{c\.session_id\}`/);
    expect(attention).toMatch(/ORDER BY cs\.scheduled_date, cs\.scheduled_time/);
  });

  test("the legacy single id still comes from the same rows", () => {
    // Kept for any caller still reading it — but derived, not queried a second time.
    expect(attention).toMatch(/timeChangeSessionId: changeRows\[0\]\?\.session_id \|\| null,/);
  });

  test("the row writes the focus and announces it", () => {
    expect(card).toMatch(/window\.__pendingFocus = item\.focus/);
    expect(card).toMatch(/dispatchEvent\(new Event\('inplace:focus'\)\)/);
  });

  test("both dashboards claim it", () => {
    for (const [name, src] of [["Dashboard", dashboard], ["CaretakerHub", hub]]) {
      expect(src).toMatch(/f\.startsWith\('session:'\)/);
      expect(src).toMatch(/window\.addEventListener\('inplace:focus', claim\)/);
      expect(src).toMatch(/window\.removeEventListener\('inplace:focus', claim\)/);
      expect(name && src).toMatch(/setVisitDetailSessionId\(id\)/);
    }
  });

  test("the focus is cleared once claimed", () => {
    // Otherwise a later remount reopens a modal the person already closed.
    //
    // v1.105.139 — the slice was 500 chars and a comment pushed the code past it, which is a
    // test that fails for a reason unrelated to the property. Bound it by the end of the
    // function instead, and check every kind the claim handles rather than the first one.
    for (const src of [dashboard, hub]) {
      const start = src.indexOf("const claim = () =>");
      const eff = src.slice(start, src.indexOf("claim();", start));
      expect(eff).toMatch(/window\.__pendingFocus = null;\n\s+setVisitDetailSessionId\(id\)/);
      // Every branch that opens something clears the focus FIRST.
      //
      // v1.105.161 — clears may now OUTNUMBER opens: the care-task branch also clears when it
      // gives up after a retry, so a focus that can never be claimed does not sit there
      // forever waiting to reopen something that no longer exists. What must never happen is
      // an open WITHOUT a clear, which is what this counts.
      const opens = eff.match(/set(VisitDetailSessionId|TaskSheet)\(/g) || [];
      const clears = eff.match(/window\.__pendingFocus = null;/g) || [];
      expect(clears.length).toBeGreaterThanOrEqual(opens.length);
      expect(opens.length).toBeGreaterThan(0);
    }
  });
});
