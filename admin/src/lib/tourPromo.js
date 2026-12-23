/**
 * Reader discount code for a tour (data.promo), e.g. an exclusive code an
 * operator gave Tripreviewall:
 *   { code: "POPO10", offer: "10% off your booking", terms: "…", validUntil: "2027-03-31" | null }
 * activePromo() returns the cleaned promo, or null when there is no usable
 * code or its last day (Hawaii time) has passed.
 */
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/;

function hawaiiToday(now = new Date()) {
  // HST is UTC-10 all year (no daylight saving).
  return new Date(now.getTime() - 10 * 3600 * 1000).toISOString().slice(0, 10);
}

function activePromo(promo, now = new Date()) {
  if (!promo || typeof promo !== "object") return null;
  const code = String(promo.code || "").trim();
  if (!CODE_RE.test(code)) return null;
  const until = promo.validUntil ? String(promo.validUntil).trim() : "";
  if (until && /^\d{4}-\d{2}-\d{2}$/.test(until) && until < hawaiiToday(now)) return null;
  return {
    code,
    offer: String(promo.offer || "").trim() || "a discount",
    terms: String(promo.terms || "").trim(),
    validUntil: until || null,
  };
}

module.exports = { activePromo, hawaiiToday, CODE_RE };
