// SmartRecruiters: the list endpoint has no description, so we only fetch the
// detail of postings that already look remote or match a search term (max 10 per board).
import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { companyName, runBoards, type BoardRef } from "./ats.js";
import { asArray, asRecord, asString, htmlToText, isoDate, makeJob, matchesTerms, safeHttpUrl } from "./util.js";
import type { Http } from "./http.js";

const DETAIL_CAP = 10;

interface Listing {
  id: string;
  name: string;
  remote: boolean;
  location: string;
  released: string | null;
  company: string;
  function: string;
  raw: Record<string, unknown>;
}

export function parseSmartRecruitersList(raw: unknown): Listing[] {
  const out: Listing[] = [];
  for (const item of asArray(asRecord(raw).content)) {
    const j = asRecord(item);
    const id = asString(j.id);
    const name = asString(j.name);
    if (!id || !name) continue;
    const loc = asRecord(j.location);
    out.push({
      id,
      name,
      remote: loc.remote === true,
      location: asString(loc.fullLocation) || [asString(loc.city), asString(loc.country).toUpperCase()].filter(Boolean).join(", "),
      released: isoDate(asString(j.releasedDate)),
      company: asString(asRecord(j.company).name),
      function: asString(asRecord(j.function).label),
      raw: j,
    });
  }
  return out;
}

export function parseSmartRecruitersDetail(raw: unknown, listing: Listing, board: Pick<BoardRef, "slug" | "company">): JobPosting | null {
  const d = asRecord(raw);
  const url = safeHttpUrl(d.postingUrl) ?? `https://jobs.smartrecruiters.com/${encodeURIComponent(board.slug)}/${encodeURIComponent(listing.id)}`;
  const sections = asRecord(asRecord(d.jobAd).sections);
  const description = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"]
    .map((k) => htmlToText(asString(asRecord(sections[k]).text), 8000))
    .filter(Boolean)
    .join("\n")
    .slice(0, 20_000);
  return makeJob({
    source: "smartrecruiters",
    sourceId: listing.id,
    title: listing.name,
    company: companyName({ ...board, ats: "smartrecruiters" }, listing.company),
    location: listing.location,
    remote: listing.remote ? true : undefined,
    description,
    url,
    applyUrl: safeHttpUrl(d.applyUrl) ?? url,
    ats: "smartrecruiters",
    atsCompany: board.slug,
    tags: [listing.function].filter(Boolean),
    postedAt: listing.released,
  });
}

async function fetchBoard(http: Http, board: BoardRef, ctx: SourceContext): Promise<JobPosting[]> {
  const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.slug)}/postings`;
  const listings: Listing[] = [];
  for (let offset = 0; offset < 200; offset += 100) {
    const page = await http.json<unknown>(`${base}?limit=100&offset=${offset}`);
    const l = parseSmartRecruitersList(page);
    listings.push(...l);
    if (l.length < 100) break;
  }
  const stub = (l: Listing) => ({ title: l.name, description: "", tags: [l.function] });
  const candidates = [
    ...listings.filter((l) => l.remote),
    ...listings.filter((l) => !l.remote && ctx.searchTerms.length > 0 && matchesTerms(stub(l), ctx.searchTerms)),
  ].slice(0, DETAIL_CAP);
  const out: JobPosting[] = [];
  for (const l of candidates) {
    try {
      const job = parseSmartRecruitersDetail(await http.json(`${base}/${encodeURIComponent(l.id)}`), l, board);
      if (job) out.push(job);
    } catch {
      /* skip one posting, keep the board healthy */
    }
  }
  return out;
}

export const smartrecruiters: JobSource = {
  id: "smartrecruiters",
  fetch: (ctx: SourceContext) => runBoards(ctx, "smartrecruiters", fetchBoard),
};
