import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, parseSalaryText, safeHttpUrl } from "./util.js";

const BASE = "https://remotive.com/api/remote-jobs";

export function parseRemotive(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).jobs)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.url);
    const title = asString(j.title);
    if (!url || !title) continue;
    const sal = parseSalaryText(asString(j.salary));
    out.push(
      makeJob({
        source: "remotive",
        sourceId: asString(j.id) || url,
        title,
        company: asString(j.company_name),
        location: asString(j.candidate_required_location),
        remote: true, // Remotive lists remote jobs only
        description: htmlToText(asString(j.description)),
        url,
        applyUrl: url,
        salaryMin: sal.min,
        salaryMax: sal.max,
        salaryCurrency: sal.currency,
        tags: [asString(j.category), ...asArray(j.tags).map(asString)].filter(Boolean),
        postedAt: isoDate(j.publication_date),
      }),
    );
  }
  return out;
}

export const remotive: JobSource = {
  id: "remotive",
  async fetch(ctx: SourceContext) {
    // Remotive asks API users to poll sparingly: at most 3 requests per run.
    const queries = ctx.searchTerms.length ? ctx.searchTerms.slice(0, 3).map((t) => `?search=${encodeURIComponent(t)}&limit=100`) : ["?limit=150"];
    const seen = new Map<string, JobPosting>();
    for (const q of queries) {
      for (const j of parseRemotive(await ctx.http.json(BASE + q))) seen.set(j.sourceId, j);
    }
    return capJobs([...seen.values()], ctx.maxPerSource);
  },
};
