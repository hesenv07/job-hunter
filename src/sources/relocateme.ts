// relocate.me has no public API (/api/ is disallowed in robots.txt). It does
// publish sitemap-jobs.xml and each job page carries schema.org JobPosting
// JSON-LD, both allowed by robots.txt. We read the newest N pages at the
// polite 1 req/s rate. Everything on the board is relocation-supported.
import { XMLParser } from "fast-xml-parser";
import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import { log } from "../core/log.js";

const SITEMAP = "https://relocate.me/sitemap-jobs.xml";
const xml = new XMLParser({ ignoreAttributes: true });

export function parseRelocateSitemap(body: string): { url: string; lastmod: string }[] {
  const urls = asArray(asRecord(asRecord(xml.parse(body)).urlset).url);
  return urls
    .map((u) => asRecord(u))
    .map((u) => ({ url: safeHttpUrl(asString(u.loc)) ?? "", lastmod: asString(u.lastmod) }))
    .filter((u) => u.url.startsWith("https://relocate.me/"))
    .sort((a, b) => b.lastmod.localeCompare(a.lastmod));
}

function titleCase(slug: string): string {
  return slug.split("-").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
}

/** Extract the JobPosting JSON-LD from a relocate.me job page. */
export function parseRelocateJobPage(html: string, url: string): JobPosting | null {
  let ld: Record<string, unknown> | null = null;
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
    try {
      const j = asRecord(JSON.parse(m[1]));
      if (j["@type"] === "JobPosting") {
        ld = j;
        break;
      }
    } catch {
      /* ignore malformed block */
    }
  }
  if (!ld) return null;
  const title = asString(ld.title);
  if (!title) return null;
  const org = asRecord(ld.hiringOrganization);
  const addr = asRecord(asRecord(Array.isArray(ld.jobLocation) ? ld.jobLocation[0] : ld.jobLocation).address);
  const path = new URL(url).pathname.split("/").filter(Boolean); // country/city/company/slug-id
  const location =
    [asString(addr.addressLocality), asString(addr.addressCountry)].filter(Boolean).join(", ") ||
    (path.length >= 2 ? `${titleCase(path[1])}, ${titleCase(path[0])}` : "");
  const salary = asRecord(asRecord(ld.baseSalary).value);
  const min = Number(salary.minValue) || null;
  const max = Number(salary.maxValue) || null;
  const id = asString(asRecord(ld.identifier).value) || path[path.length - 1] || url;
  return makeJob({
    source: "relocateme",
    sourceId: id,
    title,
    company: asString(org.name) || (path[2] ? titleCase(path[2]) : ""),
    location,
    remote: asString(ld.jobLocationType).toUpperCase() === "TELECOMMUTE" ? true : undefined,
    relocation: true,
    description: htmlToText(asString(ld.description)),
    url,
    applyUrl: url,
    companyUrl: safeHttpUrl(org.sameAs),
    salaryMin: min,
    salaryMax: max,
    salaryCurrency: min || max ? asString(asRecord(ld.baseSalary).currency) || null : null,
    tags: [asString(ld.employmentType)].filter(Boolean),
    postedAt: isoDate(asString(ld.datePosted)),
  });
}

export const relocateme: JobSource = {
  id: "relocateme",
  async fetch(ctx: SourceContext) {
    const limit = ctx.maxPages ?? 30;
    let entries: { url: string; lastmod: string }[];
    try {
      entries = parseRelocateSitemap(await ctx.http.text(SITEMAP, { robots: true }));
    } catch (e) {
      log.warn(`relocateme: sitemap unavailable (${(e as Error).message}); returning no jobs`);
      return [];
    }
    const out: JobPosting[] = [];
    for (const e of entries.slice(0, limit)) {
      try {
        const job = parseRelocateJobPage(await ctx.http.text(e.url, { robots: true }), e.url);
        if (job) out.push(job);
      } catch (err) {
        log.warn(`relocateme: page skipped (${(err as Error).message})`);
      }
    }
    return capJobs(out, ctx.maxPerSource);
  },
};
