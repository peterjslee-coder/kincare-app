// v1.167.0 — Pete: "I want to be able to train the system." ... "Suggest and confirm."
// v1.170.0 — Pete: "a tiered 'awake' review. Betty on screen? 100% awake. Hear talking that isn't
// TV but don't see a person? Mid high surety. Just hear noise that doesn't fit in… low fidelity.
// Nothing to see or hear? False positive."
const T = require("../src/utils/hubTuning");

const m = (verdict, counted, signals) => ({ verdict, counted, signals });
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const snd = (talk, media, activity, checks = 6) => ({ checks, talk, media, activity });

test("defaults and cleaning", () => {
  expect(T.cleanTuning(null)).toEqual({ personMin: 0.45, motionNearPerson: true, soundNearPerson: true, talkCounts: false, activityCounts: false });
  expect(T.cleanTuning({ personMin: 2, soundNearPerson: "no", activityCounts: true })).toMatchObject({ personMin: 0.8, soundNearPerson: true, activityCounts: true });
  expect(T.cleanSound(null)).toBeNull();
  expect(T.cleanSound({ checks: 6, talk: 99, media: -1, activity: "2" })).toEqual({ checks: 6, talk: 20, media: 0, activity: 2 });
});

describe("tiers, strongest first", () => {
  const tier = (g, o) => T.tierOf(g, o);
  test("seen and touched always count", () => {
    expect(tier({ person: true, sound: snd(0, 6, 0) })).toEqual({ tier: "seen", counts: true });
    expect(tier({ person: false, touches: 1 })).toEqual({ tier: "touch", counts: true });
  });
  // v1.170.1 — off by default after one night of the TV reading as talking (Pete, 11/30).
  test("talking is its own tier, off by default; TV talk isn't talking", () => {
    expect(tier({ person: false, sound: snd(3, 1, 0) })).toEqual({ tier: "talking", counts: false });
    expect(tier({ person: false, sound: snd(3, 1, 0) }, { tuning: { talkCounts: true } })).toEqual({ tier: "talking", counts: true });
    expect(tier({ person: false, sound: snd(2, 4, 0) }).tier).toBe("nothing"); // more TV than talk
    expect(tier({ person: false, sound: snd(1, 0, 0) }).tier).toBe("nothing"); // one check isn't enough
  });
  test("household sounds are a tier of their own, off by default", () => {
    expect(tier({ person: false, sound: snd(0, 0, 2) })).toEqual({ tier: "activity", counts: false });
    expect(tier({ person: false, sound: snd(0, 0, 2) }, { tuning: { activityCounts: true } }).counts).toBe(true);
  });
  test("movement counts only right after a person was seen, and only with the camera working", () => {
    expect(tier({ person: false, motion: true }, { personRecently: true })).toEqual({ tier: "near", counts: true });
    expect(tier({ person: false, motion: true }, { personRecently: false })).toEqual({ tier: "nothing", counts: false });
    expect(tier({ person: null, motion: true }, { personRecently: true }).tier).toBe("nothing");
    // Without the sound check, loud talk near a person still follows the old rule.
    expect(tier({ person: false, voiceSeconds: 30, sound: null }, { personRecently: true }).tier).toBe("near");
    expect(tier({ person: false, voiceSeconds: 30, sound: snd(0, 5, 0) }, { personRecently: true }).tier).toBe("nothing");
  });
});

test("nothing is suggested from a handful of marks", () => {
  const marks = many(4, () => m("tv", true, { tier: "talking" }));
  expect(T.suggestions(marks, null).suggestions).toEqual([]);
});

test("talking the camera can't see, marked mostly TV → suggest not counting it; and back", () => {
  const marks = [...many(5, () => m("tv", true, { tier: "talking" })), ...many(2, () => m("up", true, { tier: "talking" }))];
  const s = T.suggestions(marks, { talkCounts: true });
  expect(s.tiers).toEqual([expect.objectContaining({ tier: "talking", marked: 7, up: 2, tv: 5 })]);
  expect(s.score).toMatchObject({ marked: 7, right: 2, wrong: 5, missed: 0 });
  expect(s.suggestions).toEqual([expect.objectContaining({ key: "talkCounts", change: { talkCounts: false } })]);
  const good = many(6, () => m("up", false, { tier: "talking" }));
  expect(T.suggestions(good, null).suggestions).toEqual([expect.objectContaining({ key: "talkCounts", change: { talkCounts: true } })]);
});

test("household sounds that were really up → suggest counting them", () => {
  const marks = many(6, (i) => m(i < 5 ? "up" : "nothing", false, { tier: "activity" }));
  const s = T.suggestions(marks, null);
  expect(s.suggestions).toEqual([expect.objectContaining({ key: "activityCounts", change: { activityCounts: true } })]);
  expect(s.score.missed).toBe(5);
});

test("a 'person' that was the TV → stricter; someone else is still a person", () => {
  const tvPerson = T.suggestions(many(6, (i) => m(i < 2 ? "tv" : "up", true, { tier: "seen" })), null);
  expect(tvPerson.suggestions[0]).toMatchObject({ key: "personMin", change: { personMin: 0.55 } });
  const caregiver = T.suggestions(many(6, (i) => m(i < 4 ? "other" : "up", true, { tier: "seen" })), null);
  expect(caregiver.suggestions).toEqual([]);
  expect(caregiver.score.right).toBe(6);
  const lax = T.suggestions(many(6, (i) => m(i < 4 ? "up" : "nothing", false, { tier: "nothing", person: false, motion: true })), null);
  expect(lax.suggestions[0]).toMatchObject({ key: "personMin", change: { personMin: 0.35 } });
});

test("marks from before tiers are read as the nearest verdict and tier", () => {
  expect(T.verdictOf({ verdict: "right", counted: true })).toBe("up");
  expect(T.verdictOf({ verdict: "right", counted: false })).toBe("nothing");
  expect(T.verdictOf({ verdict: "not_up", counted: true })).toBe("nothing");
  expect(T.verdictOf({ verdict: "missed", counted: false })).toBe("up");
  expect(T.reasonOf({ person: true, voiceSeconds: 50 })).toBe("seen");
  expect(T.reasonOf({ touches: 2 })).toBe("touch");
  expect(T.reasonOf({ person: false, motion: true })).toBe("near");
  expect(T.reasonOf({ tier: "activity", person: true })).toBe("activity");
});

// v1.171.0 — Pete, 12/1: the noises between two pictures of her awake are her, awake.
describe("fillBetween", () => {
  const at = (min) => new Date(Date.UTC(2026, 11, 1, 3, 0) + min * 60000).toISOString();
  const clips = [
    { id: "a", takenAt: at(0) }, { id: "b", takenAt: at(3) }, { id: "c", takenAt: at(6) },
    { id: "d", takenAt: at(9) }, { id: "e", takenAt: at(50) }, { id: "f", takenAt: at(55) },
  ];
  test("fills the unmarked minutes between two up marks", () => {
    expect(T.fillBetween(clips, { a: "up", d: "up" }).sort()).toEqual(["b", "c"]);
  });
  test("one up mark fills nothing", () => {
    expect(T.fillBetween(clips, { a: "up" })).toEqual([]);
  });
  test("never across more than 30 minutes", () => {
    expect(T.fillBetween(clips, { d: "up", f: "up" })).toEqual([]);
    expect(T.FILL_MAX_MINUTES).toBe(30);
  });
  test("a minute someone marked keeps its mark and doesn't break the stretch", () => {
    expect(T.fillBetween(clips, { a: "up", b: "tv", d: "up" })).toEqual(["c"]);
  });
  test("each pair fills on its own; order of the input doesn't matter", () => {
    const shuffled = [clips[4], clips[0], clips[3], clips[1], clips[5], clips[2]];
    expect(T.fillBetween(shuffled, { a: "up", c: "up", e: "up", f: "up" }).sort()).toEqual(["b"]);
  });
  test("garbage in, nothing out", () => {
    expect(T.fillBetween(null, null)).toEqual([]);
    expect(T.fillBetween([{ id: "x", takenAt: "not a date" }, { id: "y" }], { x: "up", y: "up" })).toEqual([]);
  });
});
