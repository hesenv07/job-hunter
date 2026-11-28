import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";

export function parseArbeitnow(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).data)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.url);
    const title = asString(j.title);
    if (!url || !title) continue;
    out.push(
      makeJob({
        source: "arbeitnow",
        sourceId: asString(j.slug) || url,
        title,
        company: asString(j.company_name),
        location: asString(j.location),
        remote: j.remote === true ? true : undefined, // false is unreliable; let text decide
        description: htmlToText(asString(j.description)),
        url,
        applyUrl: url,
        tags: [...asArray(j.tags).map(asString), ...asArray(j.job_types).map(asString)],
        postedAt: isoDate(j.created_at),
      }),
    );
  }
  return out;
}

export const arbeitnow: JobSource = {
  id: "arbeitnow",
  async fetch(ctx: SourceContext) {
    const pages = ctx.maxPages ?? 3;
    const seen = new Map<string, JobPosting>();
    for (let p = 1; p <= pages; p++) {
      const raw = await ctx.http.json(`https://www.arbeitnow.com/api/job-board-api?page=${p}`);
      const jobs = parseArbeitnow(raw);
      if (!jobs.length) break;
      for (const j of jobs) seen.set(j.sourceId, j);
      if (!asString(asRecord(asRecord(raw).links).next)) break;
    }
    return capJobs([...seen.values()], ctx.maxPerSource);
  },
};
