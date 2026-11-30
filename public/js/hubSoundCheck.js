// ─── HubSoundCheck (v1.170.0) — "what kind of sound was that?" on the tablet itself ───
//
// Pete, 11/29: "Would be super useful to have a tiered 'awake' review. Betty on screen? 100%
// awake. Hear talking that isn't TV but don't see a person? Mid high surety. Just hear noise
// that doesn't fit in, like glasses clinking or something… low fidelity. Nothing to see or hear?
// False positive."
//
// Google's YAMNet (AudioSet, 521 kinds of sound) runs INSIDE the tablet's web view through
// MediaPipe, like the person check. Every ~10 s it hears the last 2 s of sound and says what
// kind it was. Only counts leave the tablet — how many checks heard talking, TV or music, or
// household sounds — plus, while the family is checking the Hub, the top few labels for that
// minute so they can see why it decided. No sound is kept by this.
//
// Self-hosted under /vendor/mediapipe-audio-1.2.3 (README there). Plain script, no JSX.
(function (root) {
  const BASE = '/vendor/mediapipe-audio-1.2.3';

  // Which YAMNet labels mean what (names exactly as in the model's label list).
  const TALK = ['Speech', 'Conversation', 'Narration, monologue', 'Shout', 'Whispering', 'Laughter',
    'Child speech, kid speaking'];
  const MEDIA = ['Television', 'Radio', 'Music', 'Background music', 'Theme music', 'Singing',
    'Musical instrument', 'Speech synthesizer', 'Jingle (music)', 'Soundtrack music'];
  const ACTIVITY = ['Dishes, pots, and pans', 'Cutlery, silverware', 'Chopping (food)', 'Door',
    'Cupboard open or close', 'Drawer open or close', 'Walk, footsteps', 'Water tap, faucet',
    'Sink (filling or washing)', 'Toilet flush', 'Microwave oven', 'Glass', 'Chink, clink',
    'Keys jangling', 'Knock', 'Slam', 'Typing', 'Cough', 'Sneeze', 'Throat clearing'];
  const TALK_MIN = 0.5;      // talking, if the TV/music score stays under MEDIA_MAX
  const MEDIA_MAX = 0.2;
  const MEDIA_MIN = 0.2;     // TV or music
  const ACTIVITY_MIN = 0.3;  // a household sound

  const maxOf = (scores, names) => names.reduce((m, n) => Math.max(m, scores[n] || 0), 0);

  /** One check: label → best score over its windows → { talk, media, activity, scores }. */
  function judge(scores) {
    const s = scores || {};
    const speech = maxOf(s, TALK), media = maxOf(s, MEDIA), act = maxOf(s, ACTIVITY);
    return {
      talk: speech >= TALK_MIN && media < MEDIA_MAX,
      media: media >= MEDIA_MIN,
      activity: act >= ACTIVITY_MIN,
      speech, mediaScore: media, activityScore: act,
    };
  }

  /** A minute of checks → what the Hub reports. top: the strongest few labels, for checking. */
  function summarize(checks) {
    const list = checks || [];
    const best = {};
    for (const c of list) for (const [k, v] of Object.entries(c.scores || {})) best[k] = Math.max(best[k] || 0, v);
    const top = Object.entries(best).filter(([k, v]) => v >= 0.15 && k !== 'Silence').sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([k, v]) => `${k} ${Math.round(v * 100)}%`);
    return {
      checks: list.length,
      talk: list.filter((c) => c.talk).length,
      media: list.filter((c) => c.media).length,
      activity: list.filter((c) => c.activity).length,
      top,
    };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { judge, summarize, TALK, MEDIA, ACTIVITY };
  if (typeof window === 'undefined') return;

  let state = 'idle'; // idle | loading | ready | failed
  let classifier = null;
  let loading = null;

  function load() {
    if (classifier) return Promise.resolve(classifier);
    if (loading) return loading;
    state = 'loading';
    const importer = new Function('u', 'return import(u)'); // eslint-disable-line no-new-func
    loading = (async () => {
      const mp = await importer(BASE + '/audio_bundle.mjs');
      const fileset = await mp.FilesetResolver.forAudioTasks(BASE + '/wasm');
      classifier = await mp.AudioClassifier.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: BASE + '/yamnet.tflite', delegate: 'CPU' },
        maxResults: 25,
        scoreThreshold: 0.05,
      });
      state = 'ready';
      return classifier;
    })().catch((e) => { state = 'failed'; loading = null; throw e; });
    return loading;
  }

  /** Float32 samples at sampleRate → one check (judge() plus its scores). */
  async function check(samples, sampleRate) {
    const c = await load();
    const results = c.classify(samples, sampleRate) || [];
    const scores = {};
    for (const r of results) {
      const head = r.classifications && r.classifications[0];
      for (const cat of (head && head.categories) || []) scores[cat.categoryName] = Math.max(scores[cat.categoryName] || 0, cat.score);
    }
    return { ...judge(scores), scores };
  }

  root.HubSoundCheck = { load, check, judge, summarize, state: () => state };
})(typeof window !== 'undefined' ? window : globalThis);
