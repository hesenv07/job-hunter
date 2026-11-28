import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";

// RemoteOK ToS: link back to the posting URL (kept in `url`) without nofollow.
export function parseRemoteOk(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(raw)) {
    const j = asRecord(item);
    if (j.legal !== undefined || !j.position) continue; // first element is the legal notice
    const url = safeHttpUrl(j.url);
    if (!url) continue;
    const min = Number(j.salary_min) || null;
    const max = Number(j.salary_max) || null;
    out.push(
      makeJob({
        source: "remoteok",
        sourceId: asString(j.id) || asString(j.slug) || url,
        title: asString(j.position),
        company: asString(j.company),
        location: asString(j.location),
        remote: true,
        description: htmlToText(asString(j.description)),
        url,
        applyUrl: safeHttpUrl(j.apply_url) ?? url,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? "USD" : null,
        tags: asArray(j.tags).map(asString),
        postedAt: isoDate(j.date) ?? isoDate(j.epoch),
      }),
    );
  }
  return out;
}

export const remoteok: JobSource = {
  id: "remoteok",
  async fetch(ctx: SourceContext) {
    return capJobs(parseRemoteOk(await ctx.http.json("https://remoteok.com/api")), ctx.maxPerSource);
  },
};
