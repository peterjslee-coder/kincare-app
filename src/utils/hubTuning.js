// ─── Teaching the Hub from the family's marks (v1.167.0, tiers v1.170.0) ───
//
// Pete, 11/27: "I want to be able to train the system." Then: "Suggest and confirm."
// Pete, 11/29: "a tiered 'awake' review. Betty on screen? 100% awake. Hear talking that isn't TV
// but don't see a person? Mid high surety. Just hear noise that doesn't fit in, like glasses
// clinking… low fidelity. Nothing to see or hear? False positive."
//
// Each reported minute gets a TIER (tierOf), strongest first:
//   touch    — someone touched the Hub                                   always counts
//   seen     — the camera saw a person (not on a screen)                 always counts
//   talking  — the sound check heard talking that wasn't TV or music      counts if talkCounts
//   activity — household sounds: dishes, a door, footsteps, water         counts if activityCounts
//   near     — movement (or, without the sound check, loud talking) within 5 minutes of a
//              person being seen                                         counts if motionNearPerson
//   nothing  — movement or noise that fits none of the above             never counts
//
// The models on the tablet can't be retrained. What the family's marks change is which tiers
// count and how sure the camera must be. In Admin → Hub check each saved minute is marked with
// what it really was:
//   up — Betty up · other — someone else · tv — TV only · nothing — nothing / no one
// (marks from v1.167.0 — right / not_up / missed — are read as the nearest of these).
// suggestions() proposes a change only when the evidence is clear; nothing changes until the
// leader taps Apply.

const DEFAULTS = Object.freeze({
  personMin: 0.45,        // how sure the camera must be that it's a person (matches hubPersonCheck.js)
  motionNearPerson: true, // movement counts within 5 minutes of seeing a person
  soundNearPerson: true,  // without the sound check: loud talking counts within 5 minutes of a person
  // v1.170.1 — off by default. Pete, 11/30: one night of it on was talking from 10:30 PM to
  // 6:25 AM; the TV's dialogue reads to the model as speech. The marks can turn it back on.
  // (Renamed from talkingCounts so a "true" saved under v1.170.0 doesn't carry over.)
  talkCounts: false,      // talking that isn't TV: "mid high surety"
  activityCounts: false,  // household sounds: "low fidelity"
});
const BOOLEANS = ["motionNearPerson", "soundNearPerson", "talkCounts", "activityCounts"];
const PERSON_MIN_RANGE = [0.3, 0.8];
const MIN_MARKS = 5;      // never suggest from fewer than this many marks of one kind
const TIERS = ["touch", "seen", "talking", "activity", "near", "nothing"];
const VERDICTS = ["up", "other", "tv", "nothing"];
const TALK_CHECKS = 2;    // talking in at least 2 of a minute's sound checks, and more than TV
const VOICE_SECONDS = 10;

const TIER_LABEL = {
  touch: "Touched the Hub", seen: "Seen on camera", talking: "Heard talking",
  activity: "Heard household sounds", near: "Moving after being seen", nothing: "Nothing that fits",
};

function cleanTuning(raw) {
  const out = { ...DEFAULTS };
  if (raw && typeof raw === "object") {
    const pm = Number(raw.personMin);
    if (Number.isFinite(pm)) out.personMin = Math.round(Math.max(PERSON_MIN_RANGE[0], Math.min(PERSON_MIN_RANGE[1], pm)) * 100) / 100;
    for (const k of BOOLEANS) if (typeof raw[k] === "boolean") out[k] = raw[k];
  }
  return out;
}

/** The sound check's counts for a minute, or null when it wasn't running. */
function cleanSound(raw) {
  if (!raw || typeof raw !== "object") return null;
  const n = (v) => Math.max(0, Math.min(20, Math.floor(Number(v) || 0)));
  return { checks: n(raw.checks), talk: n(raw.talk), media: n(raw.media), activity: n(raw.activity) };
}

/**
 * A minute's signals → { tier, counts }.
 * g: { person: true|false|null, touches, motion, voiceSeconds, sound: cleanSound() }
 * personRecently: a person was seen within the last few minutes.
 */
function tierOf(g, { personRecently = false, tuning } = {}) {
  const t = cleanTuning(tuning);
  const s = cleanSound(g && g.sound);
  const loud = (Number(g && g.voiceSeconds) || 0) >= VOICE_SECONDS;
  let tier;
  if (g && g.touches > 0) tier = "touch";
  else if (g && g.person === true) tier = "seen";
  else if (s && s.talk >= TALK_CHECKS && s.talk > s.media) tier = "talking";
  else if (s && s.activity > 0) tier = "activity";
  else if (personRecently && g && g.person !== null && ((g.motion && t.motionNearPerson) || (!s && loud && t.soundNearPerson))) tier = "near";
  else tier = "nothing";
  const counts = tier === "touch" || tier === "seen" || tier === "near"
    || (tier === "talking" && t.talkCounts) || (tier === "activity" && t.activityCounts);
  return { tier, counts };
}

/** What made a minute count, for marks saved before tiers (v1.167.0). */
function reasonOf(signals) {
  const g = signals || {};
  if (g.tier && TIERS.includes(g.tier)) return g.tier;
  if (g.touches) return "touch";
  if (g.person === true) return "seen";
  if (g.motion || g.voiceSeconds >= VOICE_SECONDS) return g.person === null ? "nothing" : "near";
  return "nothing";
}

/** A mark's verdict in the four-way terms; v1.167.0 marks are read as the nearest. */
function verdictOf(m) {
  if (VERDICTS.includes(m.verdict)) return m.verdict;
  if (m.verdict === "missed") return "up";
  if (m.verdict === "not_up") return "nothing";
  if (m.verdict === "right") return m.counted ? "up" : "nothing";
  return null;
}

/**
 * marks: [{ verdict, counted, signals }] → { score, tiers, suggestions: [{ key, change, title, why }] }.
 * Only suggests what would change the current tuning.
 */
function suggestions(marks, tuning) {
  const t = cleanTuning(tuning);
  const list = (Array.isArray(marks) ? marks : []).map((m) => ({ ...m, v: verdictOf(m), tier: reasonOf(m.signals) })).filter((m) => m.v);
  const right = (m) => (m.counted ? m.v === "up" || (m.tier === "seen" && m.v === "other") : m.v !== "up");
  const score = {
    marked: list.length,
    right: list.filter(right).length,
    wrong: list.filter((m) => m.counted && !right(m)).length,
    missed: list.filter((m) => !m.counted && m.v === "up").length,
  };
  // Per tier: how many marked, and how many were Betty up.
  const tiers = TIERS.map((k) => {
    const ms = list.filter((m) => m.tier === k);
    return { tier: k, label: TIER_LABEL[k], marked: ms.length, up: ms.filter((m) => m.v === "up").length,
      other: ms.filter((m) => m.v === "other").length, tv: ms.filter((m) => m.v === "tv").length, nothing: ms.filter((m) => m.v === "nothing").length };
  }).filter((x) => x.marked);
  const of = (k) => tiers.find((x) => x.tier === k) || { marked: 0, up: 0, other: 0, tv: 0, nothing: 0 };
  const out = [];
  const pct = (x) => `${Math.round(x * 100)}%`;
  const flip = (key, tierKey, on, offTitle, onTitle) => {
    const x = of(tierKey);
    if (x.marked < MIN_MARKS) return;
    const share = x.up / x.marked;
    if (t[key] && share < 0.5) {
      out.push({ key, change: { [key]: false }, title: offTitle,
        why: `${TIER_LABEL[tierKey]}: you marked ${x.up} of ${x.marked} as really up (${pct(share)}).` });
    } else if (!t[key] && share >= 0.8) {
      out.push({ key, change: { [key]: true }, title: onTitle,
        why: `${TIER_LABEL[tierKey]}: you marked ${x.up} of ${x.marked} as really up (${pct(share)}).` });
    }
  };
  flip("talkCounts", "talking", true, "Stop counting talking the camera can't see", "Count talking even when the camera can't see anyone");
  flip("activityCounts", "activity", false, "Stop counting household sounds", "Count household sounds like dishes and doors");
  const near = of("near");
  if (t.motionNearPerson && near.marked >= MIN_MARKS && near.up / near.marked < 0.4) {
    out.push({ key: "motionNearPerson", change: { motionNearPerson: false },
      title: "Stop counting movement once no one is in view",
      why: `${TIER_LABEL.near}: you marked ${near.up} of ${near.marked} as really up.` });
  }
  // Seen: a "person" who was really the TV or nothing → stricter. Someone else is still a person.
  const seen = of("seen");
  const falseSeen = seen.tv + seen.nothing;
  if (seen.marked >= MIN_MARKS && falseSeen / seen.marked >= 0.3 && t.personMin < PERSON_MIN_RANGE[1]) {
    const next = Math.min(PERSON_MIN_RANGE[1], Math.round((t.personMin + 0.1) * 100) / 100);
    out.push({ key: "personMin", change: { personMin: next },
      title: "Be stricter about what counts as a person",
      why: `It "saw a person" in ${seen.marked} minutes you marked, and ${falseSeen} were the TV or no one. It would need ${Math.round(next * 100)}% sure instead of ${Math.round(t.personMin * 100)}%.` });
  }
  // Minutes it didn't count but she was up, with nothing else to explain them: be less strict.
  const missedNothing = list.filter((m) => !m.counted && m.tier === "nothing");
  const missedUp = missedNothing.filter((m) => m.v === "up").length;
  if (missedNothing.length >= MIN_MARKS && missedUp / missedNothing.length >= 0.5 && t.personMin > PERSON_MIN_RANGE[0] && !out.some((o) => o.key === "personMin")) {
    const next = Math.max(PERSON_MIN_RANGE[0], Math.round((t.personMin - 0.1) * 100) / 100);
    out.push({ key: "personMin", change: { personMin: next },
      title: "Be less strict about what counts as a person",
      why: `Of ${missedNothing.length} minutes it didn't count, you marked ${missedUp} as really up. It would need ${Math.round(next * 100)}% sure instead of ${Math.round(t.personMin * 100)}%.` });
  }
  return { score, tiers, suggestions: out };
}

// ─── v1.171.0 — fill in between two "up" marks ───
//
// Pete, 12/1: "I see a picture of my mom where she's definitely awake and then there's a bunch
// of noise and then a few minutes later there's another picture of my mom. I would like the
// system to automatically recognize all the noises and persons captured in between… and label
// that time as awake in order to train the model for those noises."
//
// clips: [{ id, takenAt }] in any order. marks: { [clipId]: verdict }, the person's OWN marks
// only (inferred ones are recomputed from scratch, never chained). Returns the ids of unmarked
// clips between two minutes marked "up" no more than FILL_MAX_MINUTES apart. A minute someone
// marked as anything stays as they marked it and does not break the stretch: Betty can be up
// while the TV is on.
const FILL_MAX_MINUTES = 30;
function fillBetween(clips, marks, maxMinutes = FILL_MAX_MINUTES) {
  const m = marks || {};
  const list = (Array.isArray(clips) ? clips : [])
    .map((c) => ({ id: c.id, t: new Date(c.takenAt).getTime() }))
    .filter((c) => c.id && Number.isFinite(c.t))
    .sort((a, b) => a.t - b.t);
  const out = [];
  let anchor = null;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (m[c.id] !== "up") continue;
    if (anchor !== null && c.t - list[anchor].t <= maxMinutes * 60000) {
      for (let j = anchor + 1; j < i; j++) if (!m[list[j].id]) out.push(list[j].id);
    }
    anchor = i;
  }
  return out;
}

module.exports = {
  DEFAULTS, BOOLEANS, TIERS, VERDICTS, TIER_LABEL, cleanTuning, cleanSound, tierOf, reasonOf, verdictOf,
  suggestions, MIN_MARKS, PERSON_MIN_RANGE, fillBetween, FILL_MAX_MINUTES,
};
