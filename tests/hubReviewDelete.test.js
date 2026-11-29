// v1.167.1 — "Reviewed — delete these" on 429 saved minutes made ~1,300 sequential calls and
// ran past the app's 25 s deadline. Deleting is now a few calls however many minutes there are.
jest.mock("../src/utils/storage", () => ({
  deleteFileDataMany: jest.fn(async (refs) => refs.filter(Boolean).length),
}));
const S = require("../src/utils/storage");
const { deleteClips } = require("../src/utils/hubReview");

function fakeDb(n) {
  const rows = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, photo_ref: `r2:p${i}`, audio_ref: i % 2 ? `r2:a${i}` : null }));
  const calls = [];
  return {
    calls,
    prepare: (sql) => ({
      all: async () => { calls.push(sql); return rows; },
      run: async (arg) => { calls.push([sql, arg]); },
    }),
  };
}

test("1,200 minutes are deleted in three batches, objects before rows", async () => {
  const db = fakeDb(1200);
  expect(await deleteClips(db, "cr1")).toBe(1200);
  expect(S.deleteFileDataMany).toHaveBeenCalledTimes(3);
  const deletes = db.calls.filter((c) => Array.isArray(c));
  expect(deletes).toHaveLength(3);
  expect(deletes[0][0]).toMatch(/DELETE FROM hub_review_clips WHERE id = ANY\(\?\)/);
  expect(deletes.flatMap((d) => d[1])).toHaveLength(1200);
  expect(S.deleteFileDataMany.mock.calls[0][0]).toContain("r2:p0");
});

test("nothing saved means no storage call", async () => {
  S.deleteFileDataMany.mockClear();
  expect(await deleteClips(fakeDb(0), "cr1")).toBe(0);
  expect(S.deleteFileDataMany).not.toHaveBeenCalled();
});
