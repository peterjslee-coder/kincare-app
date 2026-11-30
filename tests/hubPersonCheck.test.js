// v1.160.0 — the on-tablet person check's rules (public/js/hubPersonCheck.js), without a browser.
// The browser half — MediaPipe loads and the model runs on real photos — is tests/e2e/hubPersonCheck.e2e.js.
global.window = global.window || {};
require("../public/js/hubPersonCheck.js");
const H = global.window.HubPersonCheck;
const det = (label, score, x, y, w, h) => ({ categories: [{ categoryName: label, score }], boundingBox: { originX: x, originY: y, width: w, height: h } });

test("a person in the room counts", () => {
  expect(H.judge([det("person", 0.8, 100, 100, 200, 400)], 640, 480).person).toBe(true);
});

test("a person on the TV doesn't", () => {
  const r = H.judge([det("tv", 0.6, 300, 50, 300, 200), det("person", 0.9, 350, 80, 100, 150)], 640, 480);
  expect(r).toMatchObject({ person: false, onScreen: 1 });
  expect(r.screens).toHaveLength(1);
});

test("…even in a frame where the TV itself wasn't recognized, once its place is remembered (seen 3 times)", () => {
  let known = [];
  for (const t of [1000, 2000, 3000]) known = H.rememberScreens(known, [{ x: 0.47, y: 0.1, w: 0.47, h: 0.42 }], t);
  expect(H.judge([det("person", 0.9, 350, 80, 100, 150)], 640, 480, known).person).toBe(false);
  // Seen once is not enough to throw a person out.
  const once = H.rememberScreens([], [{ x: 0.47, y: 0.1, w: 0.47, h: 0.42 }], 1000);
  expect(H.judge([det("person", 0.9, 350, 80, 100, 150)], 640, 480, once).person).toBe(true);
  expect(H.judge([det("person", 0.9, 350, 80, 100, 150)], 640, 480, []).person).toBe(true);
});

test("someone standing in front of the TV still counts", () => {
  // Most of her box is outside the TV's box.
  const r = H.judge([det("tv", 0.6, 300, 50, 300, 200), det("person", 0.9, 250, 100, 150, 370)], 640, 480);
  expect(r.person).toBe(true);
});

test("weak guesses don't count", () => {
  expect(H.judge([det("person", 0.3, 100, 100, 200, 400)], 640, 480).person).toBe(false);
});

test("remembered screens: refreshed when seen again, forgotten after a week, at most six", () => {
  let k = H.rememberScreens([], [{ x: 0.5, y: 0.1, w: 0.4, h: 0.4 }], 0);
  k = H.rememberScreens(k, [{ x: 0.51, y: 0.11, w: 0.4, h: 0.4 }], 1000);
  expect(k).toHaveLength(1);
  expect(k[0].n).toBe(2);
  expect(H.rememberScreens(k, [], 8 * 24 * 3600 * 1000)).toHaveLength(0);
  const many = Array.from({ length: 9 }, (_, i) => ({ x: i * 0.11, y: 0, w: 0.1, h: 0.1 }));
  expect(H.rememberScreens([], many, 5)).toHaveLength(6);
});

test("the Hub only counts a minute on a person or a touch when the check is running", () => {
  const { code } = require("./helpers/source");
  const phone = code("public/js/components/RecipientPhone.js");
  expect(phone).toMatch(/person: checking \? personSeen : null/);
  expect(phone).toMatch(/if \(known\.length && inKnownScreen\(\(j % 64\) \/ 64, Math\.floor\(j \/ 64\) \/ 48\)\) continue;/);
  const route = code("src/routes/dropIn.js");
  // v1.170.0 — the rule itself lives in utils/hubTuning.tierOf (tests/hubTuning.test.js): a
  // person or a touch always counts, movement only right after a person, sound by its tier.
  expect(route).toMatch(/const \{ tier, counts: awake \} = HT\.tierOf\(\{ person, touches, motion, voiceSeconds: voice, sound \}, \{ personRecently, tuning \}\);/);
});

test("nothing from the camera leaves the tablet but yes/no and counts", () => {
  const { code } = require("./helpers/source");
  const phone = code("public/js/components/RecipientPhone.js");
  const body = phone.match(/const body = \{ motion, voiceSeconds: Math\.round\(voiceSec\), touches, person: [^}]*\};/);
  expect(body).not.toBeNull();
  expect(body[0]).not.toMatch(/seen|boxes|image|frame|toDataURL/);
});

test("v1.170.0 — the sound check sends counts each minute; its labels only with a checked minute", () => {
  const { code } = require("./helpers/source");
  const phone = code("public/js/components/RecipientPhone.js");
  expect(phone).toMatch(/const sound = heard \? \{ checks: heard\.checks, talk: heard\.talk, media: heard\.media, activity: heard\.activity \} : null;/);
  expect(phone).toMatch(/if \(on\) sendClip\(\{ \.\.\.body, heard: top, tier: d\.tier \|\| null \}, d\.recorded === true\);/);
});

// v1.170.2 — Pete, 11/30: "it was obviously a person, lights on… Said 'guess: person 85%'" and
// it still said no person seen.
test("v1.170.2 — a person bigger than the screen box is in front of it, not on it", () => {
  // Close to the camera, standing in front of the TV: her box covers the TV's and more.
  const r = H.judge([det("tv", 0.5, 200, 100, 200, 150), det("person", 0.85, 190, 90, 220, 380)], 640, 480);
  expect(r).toMatchObject({ person: true, onScreen: 0 });
  // Inside a remembered screen but taller than it: still her.
  let known = [];
  for (const t of [1, 2, 3]) known = H.rememberScreens(known, [{ x: 0.3, y: 0.2, w: 0.4, h: 0.3 }], t);
  expect(H.judge([det("person", 0.85, 200, 80, 240, 300)], 640, 480, known).person).toBe(true);
});

test("v1.170.2 — a remembered 'screen' covering much of the picture is never trusted", () => {
  let known = [];
  for (const t of [1, 2, 3, 4]) known = H.rememberScreens(known, [{ x: 0.05, y: 0.05, w: 0.9, h: 0.8 }], t);
  expect(H.trusted(known[0])).toBe(false);
  expect(H.judge([det("person", 0.85, 300, 150, 80, 120)], 640, 480, known).person).toBe(true);
});
