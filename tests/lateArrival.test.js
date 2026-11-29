// v1.168.0 — a late check-in is named, and the receipt adds up.
// Pete, 11/29: Faith checked in 1 h 47 min late; the receipt called the cut "Left 0 min early".
const { lateArrivalMinutes, formatMinutes } = require("../src/utils/lateArrival");
const { describe: describeEntry } = require("../src/utils/ledger");

const session = { scheduled_date: "2026-11-29", scheduled_time: "09:00", care_timezone: "America/New_York" };

describe("lateArrivalMinutes", () => {
  test("measures from the booked start in the care time zone (true instants)", () => {
    // 10:47 AM Eastern = 15:47 UTC in November
    expect(lateArrivalMinutes(session, "2026-11-29T15:47:00Z")).toBe(107);
  });
  test("ordinary arrival timing is not called out", () => {
    expect(lateArrivalMinutes(session, "2026-11-29T14:15:00Z")).toBe(0); // 15 min
    expect(lateArrivalMinutes(session, "2026-11-29T13:50:00Z")).toBe(0); // early
  });
  test("unknown times give 0, never a guess", () => {
    expect(lateArrivalMinutes(session, null)).toBe(0);
    expect(lateArrivalMinutes({}, "2026-11-29T15:47:00Z")).toBe(0);
  });
  test("formats like a person would say it", () => {
    expect(formatMinutes(107)).toBe("1 h 47 min");
    expect(formatMinutes(40)).toBe("40 min");
    expect(formatMinutes(120)).toBe("2 h");
  });
});

describe("check-out receipt lines", () => {
  const row = (b) => ({ id: 1, kind: "capture", status: "succeeded", family_cents: 0, caregiver_cents: 0, breakdown: JSON.stringify(b) });

  test("a late start is its own line, and Booked minus the lines is what was paid", () => {
    // 6 h at $22 booked = $132; checked in 107 min late, left on time: 253 min → 255 billed.
    const out = describeEntry(row({
      settledAt: "check-out", quotedCents: 13200, scheduledHours: 6, hourlyCents: 2200,
      baseCents: 9350, overtimeCents: 0, breakDeductionCents: 0,
      lateMinutes: 107, lateArrivalCents: 3850, earlyMinutes: 0, earlyDepartureCents: 0,
    }));
    const labels = out.lines.map((l) => l.label);
    expect(labels[0]).toBe("Booked — 6 h at $22.00/h");
    expect(labels).toContain("Arrived 1 h 47 min late — paid from check-in");
    expect(labels.join(" ")).not.toMatch(/Left 0 min early/);
    const care = out.lines.filter((l) => !/InPlace fee|Card processing|Tip/.test(l.label));
    const sum = care.reduce((n, l) => n + l.amount, 0);
    expect(Math.round(sum * 100)).toBe(9350);
  });

  test("an older row with no lateness recorded never says 'Left 0 min early'", () => {
    const out = describeEntry(row({
      settledAt: "check-out", quotedCents: 13200, scheduledHours: 6, hourlyCents: 2200,
      baseCents: 9350, earlyMinutes: 0, earlyDepartureCents: 3850,
    }));
    const labels = out.lines.map((l) => l.label);
    expect(labels).toContain("Shorter than booked — paid from check-in");
    expect(labels.join(" ")).not.toMatch(/Left 0 min/);
  });
});

test("a visit that went as booked keeps the plain Care line", () => {
  const out = describeEntry({ id: 2, kind: "capture", status: "succeeded", breakdown: JSON.stringify({
    settledAt: "check-out", quotedCents: 17600, scheduledHours: 8, hourlyCents: 2200, hours: 8, baseCents: 17600,
  }) });
  expect(out.lines[0].label).toBe("Care — 8 h at $22.00/h");
});
