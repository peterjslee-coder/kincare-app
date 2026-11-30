// v1.170.0 — the tablet's sound check (public/js/hubSoundCheck.js): which YAMNet labels count as
// talking, TV or music, and household sounds, and what a minute reports.
const fs = require("fs");
const path = require("path");
const S = require("../public/js/hubSoundCheck.js");

test("talking only when it doesn't also sound like TV or music", () => {
  expect(S.judge({ Speech: 0.8 })).toMatchObject({ talk: true, media: false });
  expect(S.judge({ Speech: 0.8, Television: 0.3 })).toMatchObject({ talk: false, media: true });
  expect(S.judge({ Speech: 0.8, Music: 0.25 })).toMatchObject({ talk: false, media: true });
  expect(S.judge({ Speech: 0.3 })).toMatchObject({ talk: false });
});

test("household sounds", () => {
  expect(S.judge({ "Dishes, pots, and pans": 0.4 }).activity).toBe(true);
  expect(S.judge({ "Chink, clink": 0.35 }).activity).toBe(true);
  expect(S.judge({ "Walk, footsteps": 0.1 }).activity).toBe(false);
});

test("a minute reports counts and its strongest labels (Silence left out)", () => {
  const checks = [
    { ...S.judge({ Speech: 0.9 }), scores: { Speech: 0.9, Silence: 0.95 } },
    { ...S.judge({ Speech: 0.7, Television: 0.4 }), scores: { Speech: 0.7, Television: 0.4 } },
    { ...S.judge({ Door: 0.5 }), scores: { Door: 0.5 } },
  ];
  expect(S.summarize(checks)).toEqual({ checks: 3, talk: 1, media: 1, activity: 1, top: ["Speech 90%", "Door 50%", "Television 40%"] });
  expect(S.summarize([])).toEqual({ checks: 0, talk: 0, media: 0, activity: 0, top: [] });
});

test("every label it listens for is a real label in the shipped model", () => {
  const model = fs.readFileSync(path.join(__dirname, "..", "public", "vendor", "mediapipe-audio-1.2.3", "yamnet.tflite")).toString("latin1");
  const missing = [...S.TALK, ...S.MEDIA, ...S.ACTIVITY].filter((label) => !model.includes(`\n${label}\n`) && !model.includes(`${label}\n`));
  expect(missing).toEqual([]);
});
