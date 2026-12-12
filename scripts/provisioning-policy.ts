// Planning only: neither this contract nor its result authorizes a mutation.
export type QuotaPeriod = "inventory" | "daily" | "billing-period";
export type QuotaDimension = { metric: string; unit: string; period: QuotaPeriod };
export type ProvisioningRequirement = QuotaDimension & { additional: number };
export type QuotaEvidence = QuotaDimension & {
  includedLimit: number | null;
  accountWideUpperBound: number | null;
  quality: "verified-upper-bound" | "estimated" | "unknown";
};
type Reason = "invalid-plan" | "invalid-evidence" | "duplicate-evidence" | "missing-evidence" | "unverified-evidence" | "ceiling-exceeded" | "cost-unverified" | "additional-cost";
type DimensionResult = QuotaDimension & { ceiling: number | null; projected: number | null; reason: Reason | null };
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const label = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const dimension = (v: any): v is QuotaDimension => !!v && label(v.metric) && label(v.unit) && ["inventory","daily","billing-period"].includes(v.period);
const key = (v: QuotaDimension) => JSON.stringify([v.metric,v.unit,v.period]);
const fields = (v: QuotaDimension): QuotaDimension => ({metric:v.metric,unit:v.unit,period:v.period});
/**
 * Inputs are supplied by trusted provisioning adapters, not application claims.
 * Each additional value is a conservative bound, not expected average usage.
 * A complete dependency/charge dimension catalogue must be established separately.
 */
export function evaluateProvisioningPlan(requirements: unknown, evidence: unknown, additionalCost: unknown) {
  const reasons = new Set<Reason>();
  const dimensions: DimensionResult[] = [];
  const finish = () => ({status: reasons.size ? "blocked" : "within-planning-ceilings", reasons:[...reasons], dimensions, liveAdmission:"blocked"} as const);
  if (!Array.isArray(requirements) || !requirements.length) { reasons.add("invalid-plan"); return finish(); }
  if (!Array.isArray(evidence)) { reasons.add("invalid-evidence"); return finish(); }
  const grouped = new Map<string,ProvisioningRequirement>();
  for (const r of requirements) {
    if (!dimension(r) || !integer((r as ProvisioningRequirement).additional)) { reasons.add("invalid-plan"); return finish(); }
    const req = r as ProvisioningRequirement;
    const k = key(req), total = (grouped.get(k)?.additional ?? 0) + req.additional;
    if (!integer(total)) { reasons.add("invalid-plan"); return finish(); }
    grouped.set(k,{...fields(req),additional:total});
  }
  const observed = new Map<string,QuotaEvidence>();
  for (const e of evidence) {
    if (!dimension(e)) { reasons.add("invalid-evidence"); return finish(); }
    const row = e as QuotaEvidence;
    if (!(row.includedLimit === null || integer(row.includedLimit)) ||
        !(row.accountWideUpperBound === null || integer(row.accountWideUpperBound)) ||
        !["verified-upper-bound","estimated","unknown"].includes(row.quality)) {
      reasons.add("invalid-evidence"); return finish();
    }
    const k = key(row);
    if (observed.has(k)) { reasons.add("duplicate-evidence"); return finish(); }
    observed.set(k,row);
  }
  if (additionalCost !== "verified-zero") reasons.add(additionalCost === "positive" ? "additional-cost" : "cost-unverified");
  for (const [k,r] of grouped) {
    const e = observed.get(k);
    let reason: Reason | null = null, ceiling: number | null = null, projected: number | null = null;
    if (!e) reason = "missing-evidence";
    else if (e.quality !== "verified-upper-bound" || e.includedLimit === null || e.accountWideUpperBound === null) reason = "unverified-evidence";
    else {
      ceiling = Math.floor(e.includedLimit / 2);
      const total = e.accountWideUpperBound + r.additional;
      if (!integer(total)) reason = "invalid-plan";
      else { projected = total; if (total > ceiling) reason = "ceiling-exceeded"; }
    }
    if (reason) reasons.add(reason);
    dimensions.push({...fields(r),ceiling,projected,reason});
  }
  return finish();
}
