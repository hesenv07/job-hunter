import type { DB } from "../db/index.js";
import { SKILL_VOCAB, containsSkill } from "./skills.js";

export interface Bucket { key: string; sent: number; replies: number; interviews: number; rate: number }
export interface Feedback {
  byCvVersion: Bucket[];
  byRole: Bucket[];
  bySource: Bucket[];
  byCountry: Bucket[];
  byKeyword: Bucket[];
  totals: { sent: number; replies: number; interviews: number; rejections: number };
}

interface Row {
  app_id: number | null;
  method: string;
  cv_version_id: number | null;
  cv_filename: string | null;
  role_norm: string;
  source: string | null;
  location: string | null;
  title: string | null;
  description: string | null;
  outcome: string | null;
  status: string;
}

/** "Berlin, Germany" -> "Germany"; "Remote - EU" -> "Remote"; "" -> "unknown". */
export function countryOf(location: string | null): string {
  if (!location) return "unknown";
  const l = location.trim();
  if (/remote|anywhere|worldwide|global/i.test(l)) return "Remote";
  const parts = l.split(/[,;/|]/).map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] || "unknown";
}

const HUMAN_REPLY = new Set(["interview", "rejection", "question", "offer", "replied", "rejected"]);

/** Response stats for real (non dry-run) submissions: ATS applications + cold emails. */
export function computeFeedback(db: DB): Feedback {
  const rows = db.prepare(`
    SELECT a.id app_id, a.method, a.cv_version_id, v.filename cv_filename, a.role_norm, j.source, j.location, j.title, j.description,
           a.outcome, a.status
    FROM applications a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN cv_versions v ON v.id = a.cv_version_id
    WHERE a.dry_run = 0 AND a.status IN ('submitted','replied','interview','rejected','offer')
    UNION ALL
    SELECT NULL, 'email', o.cv_version_id, v.filename, COALESCE(lower(j.title), 'cold email'), 'email', j.location, j.title, j.description,
           CASE WHEN o.status = 'replied' THEN COALESCE((SELECT e.classification FROM emails e WHERE e.outreach_id = o.id ORDER BY e.received_at DESC LIMIT 1), 'replied') END,
           o.status
    FROM outreach o LEFT JOIN jobs j ON j.id = o.job_id LEFT JOIN cv_versions v ON v.id = o.cv_version_id
    WHERE o.dry_run = 0 AND o.kind = 'initial' AND o.status IN ('sent','replied')
  `).all() as Row[];

  const tally = (keyOf: (r: Row) => string[]): Bucket[] => {
    const m = new Map<string, Bucket>();
    for (const r of rows) {
      const replied = (r.outcome && HUMAN_REPLY.has(r.outcome)) || ["replied", "interview", "rejected", "offer"].includes(r.status);
      const interview = r.outcome === "interview" || r.outcome === "offer" || r.status === "interview" || r.status === "offer";
      for (const k of keyOf(r)) {
        const b = m.get(k) ?? { key: k, sent: 0, replies: 0, interviews: 0, rate: 0 };
        b.sent++;
        if (replied) b.replies++;
        if (interview) b.interviews++;
        m.set(k, b);
      }
    }
    return [...m.values()].map((b) => ({ ...b, rate: b.sent ? Math.round((b.replies / b.sent) * 1000) / 10 : 0 })).sort((a, b) => b.sent - a.sent);
  };

  const vocab = SKILL_VOCAB;
  const totals = rows.reduce(
    (t, r) => {
      t.sent++;
      if ((r.outcome && HUMAN_REPLY.has(r.outcome)) || ["replied", "interview", "rejected", "offer"].includes(r.status)) t.replies++;
      if (r.outcome === "interview" || r.status === "interview") t.interviews++;
      if (r.outcome === "rejection" || r.status === "rejected") t.rejections++;
      return t;
    },
    { sent: 0, replies: 0, interviews: 0, rejections: 0 },
  );
  return {
    byCvVersion: tally((r) => [r.cv_version_id ? `v${r.cv_version_id} ${r.cv_filename ?? ""}`.trim() : "unknown"]),
    byRole: tally((r) => [r.role_norm || "unknown"]),
    bySource: tally((r) => [r.method === "email" ? "cold email" : r.source ?? "unknown"]),
    byCountry: tally((r) => [countryOf(r.location)]),
    byKeyword: tally((r) => {
      const t = `${r.title ?? ""}\n${r.description ?? ""}`.toLowerCase();
      return vocab.filter((k) => containsSkill(t, k)).slice(0, 25);
    }).filter((b) => b.sent >= 3),
    totals,
  };
}

/** Plain-language insights (English; the summary layer translates headline numbers). */
export function feedbackInsights(f: Feedback): string[] {
  const out: string[] = [];
  const { sent, replies, interviews } = f.totals;
  if (sent < 10) {
    out.push(`Not enough data yet: ${sent} real applications/emails sent. Insights become meaningful after ~20.`);
    return out;
  }
  const rate = Math.round((replies / sent) * 1000) / 10;
  out.push(`Overall human reply rate ${rate}% (${replies}/${sent}), interviews ${interviews}.`);
  if (rate < 5) out.push("Reply rate under 5%: the CV or targeting is the bottleneck. Fix high-severity CV issues first, then narrow target roles to the ones with replies.");
  const cmp = (list: Bucket[], label: string, min = 5) => {
    const ok = list.filter((b) => b.sent >= min);
    if (ok.length < 2) return;
    const best = [...ok].sort((a, b) => b.rate - a.rate)[0];
    const worst = [...ok].sort((a, b) => a.rate - b.rate)[0];
    if (best.rate - worst.rate >= 5) out.push(`${label}: "${best.key}" gets ${best.rate}% replies vs "${worst.key}" ${worst.rate}% — focus on the former.`);
  };
  cmp(f.byCvVersion, "CV version", 5);
  cmp(f.byRole, "Role", 5);
  cmp(f.bySource, "Channel/source", 5);
  cmp(f.byCountry, "Region", 5);
  const kw = f.byKeyword.filter((b) => b.sent >= 5).sort((a, b) => b.rate - a.rate);
  if (kw.length >= 3) out.push(`Jobs mentioning ${kw.slice(0, 3).map((k) => `${k.key} (${k.rate}%)`).join(", ")} answer you most — make sure those skills are prominent in the CV's top third.`);
  return out;
}
