/**
 * v1.174.0 — the card fee on a credit-card visit. The server charges it (utils/pricing) and the
 * client quotes it (components/VisitPay.js); they must be the same arithmetic.
 */
const { code } = require("./helpers/source");
const { visitCardFeeCents, CARD_PCT, CARD_FIXED_CENTS } = require("../src/utils/pricing");
const { isCreditCard } = require("../src/utils/paymentMethod");

test("Stripe's card price, grossed up so InPlace still nets its fee", () => {
  expect(CARD_PCT).toBe(0.029);
  expect(CARD_FIXED_CENTS).toBe(30);
  expect(visitCardFeeCents(21120)).toBe(662); // $211.20 → $217.82
  const total = 21120 + visitCardFeeCents(21120);
  const stripeTakes = Math.round(total * 0.029) + 30;
  expect(total - stripeTakes).toBeGreaterThanOrEqual(21120);
  expect(visitCardFeeCents(0)).toBe(0);
});

test("the client quotes the same formula", () => {
  expect(code("public/js/components/VisitPay.js")).toMatch(/Math\.ceil\(\(a \+ 30\) \/ \(1 - 0\.029\)\) - a/);
});

test("credit cards only — debit, prepaid, banks and unknown funding pay no card fee", () => {
  expect(isCreditCard({ type: "card", card: { funding: "credit" } })).toBe(true);
  expect(isCreditCard({ type: "card", card: { funding: "debit" } })).toBe(false);
  expect(isCreditCard({ type: "card", card: { funding: "prepaid" } })).toBe(false);
  expect(isCreditCard({ type: "card", card: {} })).toBe(false);
  expect(isCreditCard({ type: "us_bank_account", us_bank_account: {} })).toBe(false);
  expect(isCreditCard(null)).toBe(false);
});
