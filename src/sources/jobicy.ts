import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { annualise, asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";

// Jobicy asks for credit with a direct link to the source; `url` is kept for that.
export function parseJobicy(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).jobs)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.url);
    const title = asString(j.jobTitle);
    if (!url || !title) continue;
    const min = annualise(Number(j.salaryMin), asString(j.salaryPeriod) || "year");
    const max = annualise(Number(j.salaryMax), asString(j.salaryPeriod) || "year");
    out.push(
      makeJob({
        source: "jobicy",
        sourceId: asString(j.id) || url,
        title,
        company: asString(j.companyName),
        location: asString(j.jobGeo) || "Anywhere",
        remote: true,
        description: htmlToText(asString(j.jobDescription) || asString(j.jobExcerpt)),
        url,
        applyUrl: url,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? asString(j.salaryCurrency) || null : null,
        tags: [...asArray(j.jobIndustry).map(asString), ...asArray(j.jobType).map(asString), asString(j.jobLevel)].filter(Boolean),
        postedAt: isoDate(j.pubDate),
      }),
    );
  }
  return out;
}

export const jobicy: JobSource = {
  id: "jobicy",
  async fetch(ctx: SourceContext) {
    return capJobs(parseJobicy(await ctx.http.json("https://jobicy.com/api/v2/remote-jobs?count=50")), ctx.maxPerSource);
  },
};
