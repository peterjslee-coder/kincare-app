// Map tiles must say which site is asking. (v1.170.4)
//
// The server sends `Referrer-Policy: no-referrer`, so Leaflet's tile requests went out with no
// Referer and OpenStreetMap answered every one with a striped "Access blocked" image. The fix
// lives in one helper, addOsmTiles() in utils.js. A map that calls L.tileLayer itself skips
// the fix and goes blank again, so this suite forbids it everywhere else.

const fs = require("fs");
const path = require("path");
const { raw, code } = require("./helpers/source");

const COMPONENTS = path.join(__dirname, "..", "public", "js", "components");

describe("OpenStreetMap tiles", () => {
  test("the shared helper sends the origin as Referer", () => {
    const u = code("public/js/utils.js");
    expect(u).toMatch(/const addOsmTiles = window\.addOsmTiles = \(map\) => L\.tileLayer\(OSM_TILE_URL, \{/);
    expect(u).toMatch(/referrerPolicy: 'strict-origin-when-cross-origin'/);
    expect(u).toMatch(/const OSM_TILE_URL = 'https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png';/);
  });

  test("no component builds its own tile layer", () => {
    const offenders = [];
    for (const f of fs.readdirSync(COMPONENTS).filter((n) => n.endsWith(".js"))) {
      if (/L\.tileLayer\(/.test(code(`public/js/components/${f}`))) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  test("every map in the app uses the helper", () => {
    for (const f of ["Caregivers.js", "FindWork.js", "AreaMap.js"]) {
      expect(raw(`public/js/components/${f}`)).toMatch(/addOsmTiles\(map\);/);
    }
  });

  test("CSP still allows the tile host", () => {
    expect(raw("src/server.js")).toMatch(/"https:\/\/tile\.openstreetmap\.org"/);
  });
});
