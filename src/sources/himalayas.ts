import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { annualise, asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";

export function parseHimalayas(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).jobs)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.guid) ?? safeHttpUrl(j.applicationLink);
    const title = asString(j.title);
    if (!url || !title) continue;
    const slug = asString(j.companySlug);
    const min = annualise(Number(j.minSalary), asString(j.salaryPeriod) || "year");
    const max = annualise(Number(j.maxSalary), asString(j.salaryPeriod) || "year");
    const loc = asArray(j.locationRestrictions).map(asString).filter(Boolean);
    out.push(
      makeJob({
        source: "himalayas",
        sourceId: asString(j.guid) || url,
        title,
        company: asString(j.companyName),
        location: loc.length ? loc.join(", ") : "Worldwide",
        remote: true, // Himalayas lists remote jobs only
        description: htmlToText(asString(j.description) || asString(j.excerpt)),
        url,
        applyUrl: safeHttpUrl(j.applicationLink) ?? url,
        companyUrl: slug ? `https://himalayas.app/companies/${slug}` : null,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? asString(j.currency) || null : null,
        tags: [...asArray(j.categories).map(asString), ...asArray(j.seniority).map(asString)],
        postedAt: isoDate(j.pubDate),
      }),
    );
  }
  return out;
}

export const himalayas: JobSource = {
  id: "himalayas",
  async fetch(ctx: SourceContext) {
    const pages = ctx.maxPages ?? 5; // 20 jobs per page (API maximum)
    const seen = new Map<string, JobPosting>();
    let cursor = "";
    for (let p = 0; p < pages; p++) {
      const raw = await ctx.http.json(`https://himalayas.app/jobs/api?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      const jobs = parseHimalayas(raw);
      for (const j of jobs) seen.set(j.sourceId, j);
      cursor = asString(asRecord(raw).nextCursor);
      if (!cursor || !jobs.length) break;
    }
    return capJobs([...seen.values()], ctx.maxPerSource);
  },
};
