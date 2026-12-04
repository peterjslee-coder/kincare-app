// The outreach-reply push lands on Admin → Outreach, behind a passkey. (v1.174.1)
//
// Pete, 12/4: "When I click on the push notification for an outreach reply, it opens the app. I
// would prefer that it opens the app, asks for my passkey, and takes me to admin, and then opens
// outreach." outreach_reply had no router branch and no `page`, so the tap did nothing.
// Runs the REAL router and the REAL service-worker click handler, like cancelFeePushLands.

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const appSrc = read("public/js/app.js");
const swSrc = read("public/sw.js");
const panel = read("public/js/components/AdminPanel.js");
const utils = read("public/js/utils.js");

function loadRouter() {
  const start = appSrc.indexOf("window.__handlePushNavigate = (d) => {");
  const end = appSrc.indexOf("\n    };\n  }, []);", start);
  const fnSrc = appSrc.slice(start, end + "\n    };".length);
  const pages = [], events = [];
  const win = { dispatchEvent: (e) => events.push(e.type) };
  vm.runInNewContext(fnSrc, {
    window: win, setCurrentPage: (p) => pages.push(p), setSelectedCareTeamId: () => {},
    setInterval: () => 0, clearInterval: () => {}, setTimeout: (fn) => fn(),
    Event: function Event(type) { this.type = type; }, String,
  });
  return { nav: win.__handlePushNavigate, win, pages, events };
}

function swClick(data) {
  const start = swSrc.indexOf("self.addEventListener('notificationclick'");
  const end = swSrc.indexOf("\n});", start);
  let opened = null;
  const listeners = {};
  vm.runInNewContext(swSrc.slice(start, end + 4), {
    self: { addEventListener: (n, f) => { listeners[n] = f; }, location: { origin: "https://x" } },
    clients: { matchAll: async () => [], openWindow: (u) => { opened = u; } },
    String, encodeURIComponent,
  });
  let p;
  listeners.notificationclick({ action: "", notification: { close() {}, data }, waitUntil: (x) => { p = x; } });
  return p.then(() => opened);
}

test("a warm or native tap asks for the passkey, then opens Admin on Outreach", () => {
  const r = loadRouter();
  r.nav({ type: "outreach_reply", url: "/?adminTab=outreach" });
  expect(r.pages[0]).toBe("admin");
  expect(r.win.__pendingAdminTab).toBe("outreach");
  expect(r.win.__pendingAdminUnlock).toBe(true);
  expect(r.events).toContain("inplace:admin-unlock");
});

test("a cold web-push tap opens the same place", async () => {
  expect(await swClick({ type: "outreach_reply" })).toBe("/?page=admin&adminTab=outreach&unlock=1");
});

test("the cold URL is parked before the query string is stripped", () => {
  expect(appSrc).toMatch(/p\.get\('adminTab'\)[\s\S]{0,120}__pendingAdminTab = adminTab/);
  expect(appSrc).toMatch(/p\.get\('unlock'\) === '1'\) window\.__pendingAdminUnlock = true/);
});

test("Admin is covered until a real passkey check passes", () => {
  expect(panel).toMatch(/useState\(\(\) => !!window\.__pendingAdminUnlock\)/);
  expect(panel).toMatch(/\/api\/admin\/ip-verify\/challenge/);
  expect(panel).toMatch(/\/api\/admin\/ip-verify\/verify/);
  expect(panel).toMatch(/addEventListener\('inplace:admin-unlock'/);
});

test("a native tap before the router exists is parked, not dropped", () => {
  expect(utils).toMatch(/window\.__pendingPushTap = data \|\| \{\}/);
  expect(appSrc).toMatch(/window\.__pendingPushTap = null;\s*window\.__handlePushNavigate\(parked\)/);
});
