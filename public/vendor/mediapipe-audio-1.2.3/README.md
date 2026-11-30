# MediaPipe Tasks Audio 1.2.3 + YAMNet (v1.170.0)

Self-hosted for the InPlace Hub's on-tablet sound check (`public/js/hubSoundCheck.js`).
Nothing here is sent anywhere: the model runs inside the tablet's web view, and only counts
("talking", "TV or music", "household sounds") leave the tablet.

- `audio_bundle.mjs`, `wasm/audio_wasm_internal.{js,wasm}`: npm `@mediapipe/tasks-audio@1.2.3`
  (Apache-2.0, Google).
- `yamnet.tflite`: Google's YAMNet audio classifier (AudioSet, 521 classes, Apache-2.0), the
  MediaPipe build with its label list embedded. storage.googleapis.com was unreachable from the
  build sandbox, so it was taken from npm `crycue-native-monitor-poc@0.2.0`
  (android/src/main/assets/crycue/yamnet.tflite), whose provenance file names the source
  `https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite`,
  "modified": false. Checked: the embedded labels include "Speech", "Television",
  "Dishes, pots, and pans".
  sha256 4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf
