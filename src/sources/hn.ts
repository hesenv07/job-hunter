import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { asArray, asRecord, asString, capJobs, detectRelocation, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import { detectAtsFromUrl } from "./boards.js";
import { log } from "../core/log.js";

const ROLE_RX =
  /\b(engineer|developer|designer|scientist|manager|architect|devops|sre|analyst|lead|head of|cto|founder|product|data|ml|machine learning|qa|researcher|programmer|administrator|specialist|full[- ]?stack|back[- ]?end|front[- ]?end|software|swe|intern)\b/i;
const FLAG_RX = /^(?:(?:remote|onsite|on-site|hybrid)(?:\s*(?:or|and|\/|,|&)\s*(?:remote|onsite|on-site|hybrid))*|(?:visa|relocation|full[- ]?time|part[- ]?time|contract|intern(?:ship)?|h-?1b|equity|salary)\b.*)$/i;
const LOC_RX = /,|\bremote\b|\bonsite\b|\bon-site\b|\bhybrid\b|\b(usa|us|uk|eu|emea|europe|germany|berlin|london|nyc|new york|sf|san francisco|canada|toronto|paris|amsterdam|worldwide|global)\b/i;

function decodeHref(h: string): string {
  return h.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
}

/** Parse one top-level "Ask HN: Who is hiring?" comment. Returns null when the first line is not a "Company | Role | ..." header. */
export function parseHnComment(c: unknown): JobPosting | null {
  const o = asRecord(c);
  const html = asString(o.text);
  const id = asString(o.id);
  if (!html || !id) return null;
  const firstChunk = html.split(/<p>|<br\s*\/?>/i)[0];
  const header = htmlToText(firstChunk, 500).replace(/\s+/g, " ").trim();
  const parts = header.split("|").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  const hrefs = [...html.matchAll(/href="([^"]+)"/gi)].map((m) => safeHttpUrl(decodeHref(m[1]))).filter((u): u is string => !!u);
  const headerHrefs = [...firstChunk.matchAll(/href="([^"]+)"/gi)].map((m) => safeHttpUrl(decodeHref(m[1]))).filter((u): u is string => !!u);

  const company = parts[0].replace(/\((?:https?:\/\/)?[^)]*\)/g, "").replace(/\bis hiring\b.*$/i, "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!company) return null;
  const rest = parts.slice(1);
  const role = rest.find((p) => !FLAG_RX.test(p) && ROLE_RX.test(p));
  const location = rest.filter((p) => p !== role && !FLAG_RX.test(p) && LOC_RX.test(p) && !ROLE_RX.test(p)).join("; ");
  const title = role ?? rest.find((p) => !FLAG_RX.test(p) && !LOC_RX.test(p)) ?? rest.find((p) => !FLAG_RX.test(p)) ?? rest[0];
  const flags = rest.filter((p) => FLAG_RX.test(p)).join(" ");
  const headerLower = header.toLowerCase();
  const remote = /\bremote\b/i.test(header) && !/\b(no|not) remote\b/i.test(header) ? true : /\bonsite\b|\bon-site\b/i.test(header) ? false : null;

  const body = htmlToText(html.replace(/<p>/gi, "\n"));
  let relocation = detectRelocation(body);
  if (relocation === null && /\bvisa\b|\brelocation\b/i.test(headerLower) && !/\bno (visa|relocation)\b/i.test(headerLower)) relocation = true;

  const apply = hrefs.find((u) => /careers|jobs|apply|greenhouse|lever\.co|ashbyhq|workable|smartrecruiters/i.test(u)) ?? null;
  const ats = apply ? detectAtsFromUrl(apply) : null;
  return makeJob({
    source: "hn",
    sourceId: id,
    title,
    company,
    location: location || (remote ? "Remote" : ""),
    remote,
    relocation,
    description: body,
    url: `https://news.ycombinator.com/item?id=${id}`,
    applyUrl: apply,
    companyUrl: headerHrefs[0] ?? hrefs.find((u) => u !== apply) ?? null,
    ats: ats?.ats ?? null,
    atsCompany: ats?.slug ?? null,
    tags: flags ? [flags.slice(0, 60)] : [],
    postedAt: isoDate(asString(o.created_at)),
  });
}

export function parseHnThread(raw: unknown): JobPosting[] {
  const out: JobPosting[] = [];
  for (const c of asArray(asRecord(raw).children)) {
    const j = parseHnComment(c); // only top-level comments are postings
    if (j) out.push(j);
  }
  return out;
}

export const hn: JobSource = {
  id: "hn",
  async fetch(ctx: SourceContext) {
    const search = asRecord(await ctx.http.json("https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=10"));
    const story = asArray(search.hits).map(asRecord).find((h) => /^Ask HN: Who is hiring\?/i.test(asString(h.title)));
    const id = story ? asString(story.objectID) : "";
    if (!id) {
      log.warn("hn: no 'Who is hiring' thread found");
      return [];
    }
    return capJobs(parseHnThread(await ctx.http.json(`https://hn.algolia.com/api/v1/items/${encodeURIComponent(id)}`)), ctx.maxPerSource);
  },
};
