import { XMLParser } from "fast-xml-parser";
import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import { log } from "../core/log.js";

export const WWR_FEEDS = [
  "https://weworkremotely.com/remote-jobs.rss",
  "https://weworkremotely.com/categories/remote-programming-jobs.rss",
  "https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss",
  "https://weworkremotely.com/categories/remote-back-end-programming-jobs.rss",
  "https://weworkremotely.com/categories/remote-front-end-programming-jobs.rss",
  "https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss",
  "https://weworkremotely.com/categories/remote-product-jobs.rss",
];

const parser = new XMLParser({ ignoreAttributes: true, processEntities: true, trimValues: true });

export function parseWwrRss(xml: string): JobPosting[] {
  const doc = asRecord(parser.parse(xml));
  const channel = asRecord(asRecord(doc.rss).channel);
  const items = Array.isArray(channel.item) ? channel.item : channel.item ? [channel.item] : [];
  const out: JobPosting[] = [];
  for (const it of items) {
    const j = asRecord(it);
    const url = safeHttpUrl(j.link) ?? safeHttpUrl(j.guid);
    const rawTitle = asString(j.title);
    if (!url || !rawTitle) continue;
    // WWR titles look like "Company: Role".
    const idx = rawTitle.indexOf(": ");
    const company = idx > 0 ? rawTitle.slice(0, idx) : "";
    const title = idx > 0 ? rawTitle.slice(idx + 2) : rawTitle;
    const desc = htmlToText(asString(j.description));
    const hq = /Headquarters:\s*([^\n]+)/i.exec(desc)?.[1]?.trim() ?? "";
    const region = asString(j.region);
    const location = [region, asString(j.country)].filter(Boolean).join(", ") || hq || "Remote";
    out.push(
      makeJob({
        source: "weworkremotely",
        sourceId: asString(j.guid) || url,
        title,
        company,
        location,
        remote: true,
        description: desc,
        url,
        applyUrl: url,
        companyUrl: safeHttpUrl(asString(j.url)) ?? null,
        tags: [asString(j.category), asString(j.type), ...asString(j.skills).split(",")].map((s) => s.trim()).filter(Boolean),
        postedAt: isoDate(asString(j.pubDate)),
      }),
    );
  }
  return out;
}

export const weworkremotely: JobSource = {
  id: "weworkremotely",
  async fetch(ctx: SourceContext) {
    const seen = new Map<string, JobPosting>();
    const feeds = WWR_FEEDS.slice(0, ctx.maxPages ?? WWR_FEEDS.length);
    for (const feed of feeds) {
      try {
        for (const j of parseWwrRss(await ctx.http.text(feed, { robots: true }))) seen.set(j.sourceId, j);
      } catch (e) {
        log.warn(`weworkremotely feed failed: ${(e as Error).message}`);
      }
    }
    return capJobs([...seen.values()], ctx.maxPerSource);
  },
};
