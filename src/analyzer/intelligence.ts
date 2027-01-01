export type FlagReason = "duplicate_ip" | "duplicate_endpoint" | "high_scam_score" | "dns_unresolved" | "country_mismatch" | "malformed_sni" | "parse_warning";
export type SniIssue = "ip_as_sni" | "path_in_sni" | "invalid_domain" | "missing_sni_for_tls";
export type LatencyState = "TCP_CONNECTED" | "TIMEOUT" | "UNREACHABLE" | "UNTESTED";
export interface CanonicalCountry { iso2: string; name: string; flag: string }
export interface LatencySummary { alivePercent: number; p50: number | null; p95: number | null; timeoutCount: number; unreachableCount: number }
const displayNames = new Intl.DisplayNames(["en"], { type: "region" });
const aliases: Record<string, string> = {
  turkey: "TR", türkiye: "TR", turkiye: "TR", "russian federation": "RU", russia: "RU",
  uk: "GB", "united kingdom": "GB", "great britain": "GB", usa: "US",
  "united states": "US", "united states of america": "US", deutschland: "DE",
  "south korea": "KR", "north korea": "KP", uae: "AE", "viet nam": "VN",
  czechia: "CZ", "czech republic": "CZ", "ivory coast": "CI"
};
export function normalizeCountry(input: string): CanonicalCountry | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const key = raw.normalize("NFKC").toLocaleLowerCase("en").replace(/[._]/g, " ").replace(/\s+/g, " ");
  let iso2 = aliases[key] ?? (/^[a-z]{2}$/i.test(raw) ? raw.toUpperCase() : "");
  if (!iso2) {
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (displayNames.of(code)?.toLocaleLowerCase("en") === key) iso2 = code;
    }
  }
  if (!/^[A-Z]{2}$/.test(iso2) || displayNames.of(iso2) === iso2) return null;
  return { iso2, name: displayNames.of(iso2) ?? raw, flag: String.fromCodePoint(...[...iso2].map(c => 127397 + c.charCodeAt(0))) };
}
export function validateSni(sni: string | undefined, security = "", transport = ""): SniIssue[] {
  const value = String(sni ?? "").trim();
  const issues: SniIssue[] = [];
  const tlsExpected = /tls|reality/i.test(security) || /^(ws|grpc|xhttp)$/i.test(transport);
  if (!value && tlsExpected) issues.push("missing_sni_for_tls");
  if (value) {
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) || value.includes(":")) issues.push("ip_as_sni");
    if (/[\\/?\s]/.test(value)) issues.push("path_in_sni");
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value)) issues.push("invalid_domain");
  }
  return [...new Set(issues)];
}
export function latencySummary(rows: Array<{ latencyMs?: number | null; latencyStatus?: string }>): LatencySummary {
  const tested = rows.filter(r => r.latencyStatus === "TCP_CONNECTED" && Number.isFinite(r.latencyMs));
  const sorted = tested.map(r => Number(r.latencyMs)).sort((a, b) => a - b);
  const percentile = (p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : null;
  return { alivePercent: rows.length ? tested.length / rows.length * 100 : 0, p50: percentile(.5), p95: percentile(.95), timeoutCount: rows.filter(r => r.latencyStatus === "TIMEOUT").length, unreachableCount: rows.filter(r => r.latencyStatus === "UNREACHABLE").length };
}
export function redactReportRow(row: Record<string, unknown>) {
  const safe: Record<string, unknown> = {};
  for (const key of ["host","port","protocol","transport","sni","latencyMs","latencyStatus","ip","country","countryCode","region","city","asn","org","ipType","status","flagReasons","scamalytics_score","scamalytics_risk"]) {
    const value = row[key];
    if (value !== undefined && value !== null) safe[key] = value;
  }
  return safe;
}
export function flagReasonLabels(reasons: FlagReason[] = []): string[] {
  const labels: Record<FlagReason, string> = { duplicate_ip: "Duplicate IP", duplicate_endpoint: "Duplicate endpoint", high_scam_score: "High risk", dns_unresolved: "DNS unresolved", country_mismatch: "Country mismatch", malformed_sni: "SNI warning", parse_warning: "Parse warning" };
  return [...new Set(reasons)].map(reason => labels[reason]);
}
