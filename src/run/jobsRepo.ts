import type { DB } from "../db/index.js";
import { now } from "../db/index.js";
import type { JobPosting } from "../types.js";
import { normCompany, normRole } from "../core/normalize.js";
import { jobContentHash } from "../match/compact.js";

export interface JobRowDb {
  id: number; key: string; dedupe_key: string; source: string; source_id: string; title: string; company: string; company_norm: string; role_norm: string;
  location: string; remote: number | null; relocation: number | null; description: string; url: string; apply_url: string | null; ats: string | null;
  company_url: string | null; ats_company: string | null; salary_min: number | null; salary_max: number | null; salary_currency: string | null; tags_json: string;
  posted_at: string | null; first_seen_at: string; last_seen_at: string; score: number | null; score_rule: number | null; score_llm: number | null;
  score_reasons_json: string | null; eligible: number | null; status: string; content_hash?: string | null;
}

export function rowToPosting(r: JobRowDb): JobPosting {
  return {
    source: r.source as JobPosting["source"],
    sourceId: r.source_id,
    title: r.title,
    company: r.company,
    location: r.location,
    remote: r.remote === null ? null : !!r.remote,
    relocation: r.relocation === null ? null : !!r.relocation,
    description: r.description,
    url: r.url,
    applyUrl: r.apply_url,
    ats: r.ats as JobPosting["ats"],
    atsCompany: r.ats_company,
    companyUrl: r.company_url,
    salaryMin: r.salary_min,
    salaryMax: r.salary_max,
    salaryCurrency: r.salary_currency,
    tags: JSON.parse(r.tags_json || "[]"),
    postedAt: r.posted_at,
  };
}

const b = (v: boolean | null) => (v === null || v === undefined ? null : v ? 1 : 0);

/**
 * Upsert postings. Cross-source duplicates (same company + role family) are kept but marked
 * 'duplicate'; when the newcomer carries ATS info and the original does not, roles swap.
 */
export function upsertJobs(db: DB, postings: JobPosting[], runId: number | null): { inserted: number[]; updated: number } {
  const inserted: number[] = [];
  let updated = 0;
  const t = now();
  const getByKey = db.prepare("SELECT id FROM jobs WHERE key = ?");
  const touch = db.prepare("UPDATE jobs SET last_seen_at = ?, apply_url = COALESCE(apply_url, ?), ats = COALESCE(ats, ?), ats_company = COALESCE(ats_company, ?), company_url = COALESCE(company_url, ?) WHERE id = ?");
  const findDup = db.prepare("SELECT id, ats, status FROM jobs WHERE dedupe_key = ? AND status != 'duplicate' AND first_seen_at >= ? ORDER BY id LIMIT 1");
  const ins = db.prepare(`INSERT INTO jobs(key, dedupe_key, source, source_id, title, company, company_norm, role_norm, location, remote, relocation, description, url, apply_url, ats, company_url, ats_company,
    salary_min, salary_max, salary_currency, tags_json, posted_at, first_seen_at, last_seen_at, first_run_id, status, content_hash)
    VALUES (@key,@dedupe,@source,@sourceId,@title,@company,@cn,@rn,@location,@remote,@relocation,@description,@url,@applyUrl,@ats,@companyUrl,@atsCompany,@salaryMin,@salaryMax,@salaryCurrency,@tags,@postedAt,@t,@t,@runId,@status,@hash)`);
  const markDup = db.prepare("UPDATE jobs SET status = 'duplicate' WHERE id = ?");
  const since = new Date(Date.now() - 60 * 86400000).toISOString();

  db.transaction(() => {
    for (const p of postings) {
      if (!p.title || !p.company || !p.url) continue;
      const key = `${p.source}:${p.sourceId}`.slice(0, 500);
      const existing = getByKey.get(key) as { id: number } | undefined;
      if (existing) {
        touch.run(t, p.applyUrl, p.ats, p.atsCompany, p.companyUrl ?? null, existing.id);
        updated++;
        continue;
      }
      const cn = normCompany(p.company);
      const rn = normRole(p.title);
      const dedupe = `${cn}|${rn}`;
      const dup = findDup.get(dedupe, since) as { id: number; ats: string | null; status: string } | undefined;
      let status = "new";
      if (dup) {
        if (p.ats && !dup.ats && ["new", "scored", "below_threshold"].includes(dup.status)) markDup.run(dup.id);
        else status = "duplicate";
      }
      const id = Number(
        ins.run({
          key, dedupe, source: p.source, sourceId: p.sourceId, title: p.title.slice(0, 300), company: p.company.slice(0, 200), cn, rn,
          location: (p.location ?? "").slice(0, 300), remote: b(p.remote), relocation: b(p.relocation), description: (p.description ?? "").slice(0, 20000),
          url: p.url, applyUrl: p.applyUrl, ats: p.ats, companyUrl: p.companyUrl ?? null, atsCompany: p.atsCompany, salaryMin: p.salaryMin, salaryMax: p.salaryMax,
          salaryCurrency: p.salaryCurrency, tags: JSON.stringify(p.tags ?? []), postedAt: p.postedAt, t, runId, status,
          hash: jobContentHash({ title: p.title, company: p.company, location: p.location ?? "", description: p.description ?? "" }),
        }).lastInsertRowid,
      );
      if (status === "new") inserted.push(id);
    }
  })();
  return { inserted, updated };
}
