// Resolve aggregator jobs (weworkremotely, arbeitnow, remoteok, himalayas, jobicy, hn, ...) to the
// company's own public ATS posting, so they can be applied to through a form adapter.
//
// Two steps per job, cheapest first:
//   1. Link: an ATS URL already in the job (apply_url, url, description), else ONE plain GET of the
//      posting page (robots.txt respected, no cookies, no login). Pages that hide the apply link
//      behind an account are recognised and skipped.
//   2. Board: the company's ATS board (known in ats_boards, found in step 1, or probed by slugs derived
//      from the company's full name), then the posting with the same title on that board.
// Results are cached in kv (per job and per probed board), requests are throttled per host by Http,
// and every board found is learned into ats_boards so later runs fetch it directly.
import type { DB } from "../db/index.js";
import { kvGet, kvSet, now } from "../db/index.js";
import type { AtsKind, JobPosting } from "../types.js";
import type { Http } from "./http.js";
import { HttpError, RobotsDisallowedError } from "./http.js";
import { detectAtsFromUrl, type BoardAts } from "./boards.js";
import { parseGreenhouse } from "./greenhouse.js";
import { parseLever } from "./lever.js";
import { parseAshby } from "./ashby.js";
import { parseWorkable } from "./workable.js";
import { normCompany } from "../core/normalize.js";
import { log } from "../core/log.js";
import { resolveFormUrl } from "../apply/urls.js";

/** ATS kinds we have a form adapter for (SmartRecruiters is fetched but never auto-applied). */
export const RESOLVE_ATS: BoardAts[] = ["greenhouse", "ashby", "lever", "workable"];

export interface ResolveOptions {
  /** Max jobs looked at per call. */
  limit?: number;
  /** Max aggregator page GETs per call. */
  maxPageFetches?: number;
  /** Max board API requests (probes + list fetches) per call. */
  maxBoardRequests?: number;
  /** Re-try a job that resolved to nothing after this many days. */
  retryDays?: number;
  /** Re-probe a slug that had no board after this many days. */
  probeTtlDays?: number;
  nowMs?: number;
}

export interface ResolveStats {
  considered: number;
  resolved: number;
  viaLink: number;
  viaBoard: number;
  duplicates: number;
  loginWalled: number;
  unresolved: number;
  cached: number;
  pageFetches: number;
  boardRequests: number;
  boardsLearned: number;
}

export interface ResolveRow {
  id: number;
  source: string;
  title: string;
  company: string;
  company_norm: string;
  role_norm: string;
  url: string;
  apply_url: string | null;
  description: string;
  location: string;
}

/** Aggregator hosts whose posting page hides the employer's apply link behind an account. Never fetched. */
const LOGIN_GATED_HOSTS = /(^|\.)(weworkremotely\.com|linkedin\.com|indeed\.com|glassdoor\.com|wellfound\.com|angel\.co|otta\.com|welcometothejungle\.com)$/i;
/** Page text that means "log in / create an account to apply": the link is not public, skip it. */
const LOGIN_WALL = /apply-btn--locked|create an account to (view|apply|see)|(log|sign) ?in to (apply|view|see)|login required to apply|members only/i;

const ATS_URL_IN_TEXT =
  /https?:\/\/(?:(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io|jobs(?:\.eu)?\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|[a-z0-9-]+\.workable\.com)\/[^\s"'<>)\]\\]*/gi;

// ------------------------------------------------------------------ pure helpers

/** All ATS URLs in a blob of text or HTML (JSON-escaped slashes and &amp; are undone first). */
export function extractAtsUrls(text: string): string[] {
  const t = text.replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const out = new Set<string>();
  for (const m of t.matchAll(ATS_URL_IN_TEXT)) out.add(m[0].replace(/[.,;:]+$/, ""));
  return [...out];
}

const LEGAL = /\b(inc|llc|ltd|limited|gmbh|ag|bv|b\.v|nv|sa|sas|sarl|srl|plc|corp|corporation|oy|ab|as|aps|pty|pte|kk|se|job board|careers|jobs)\b\.?/g;

/**
 * Board slugs to try for a company, derived from its FULL name only (no first-word guesses, which would
 * hit other companies' boards): "Gusto, Inc." -> gusto; "Customer.io" -> customerio, customer-io;
 * "Cockroach Labs" -> cockroachlabs, cockroach-labs, cockroach (suffix-stripped full name).
 */
export function slugCandidates(company: string): string[] {
  const base = company.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/\(.*?\)/g, " ");
  const noLegal = base.replace(LEGAL, " ").replace(/\s+/g, " ").trim();
  const forms = [noLegal, normCompany(company)];
  const out: string[] = [];
  for (const f of forms) {
    const joined = f.replace(/[^a-z0-9]/g, "");
    const dashed = f.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    for (const s of [joined, dashed]) if (s.length >= 2 && s.length <= 60 && !out.includes(s)) out.push(s);
  }
  return out;
}

const SENIOR = /^(senior|staff|principal|lead|head|junior|intern|associate|mid|director|manager|vp|chief)$/;

function titleTokens(t: string): string[] {
  return t
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/&/g, " and ")
    .replace(/\bsr\b\.?/g, "senior")
    .replace(/\bjr\b\.?/g, "junior")
    .replace(/\b(remote|hybrid|onsite|on-site|full[- ]?time|m\/w\/d|f\/m\/d|m\/f\/d|w\/m\/d|all genders)\b/g, " ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

/** "Senior Software Engineer, Payments - Remote (EU)" and the same title on the ATS -> 1; unrelated -> ~0. */
export function titleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (!ta.length || !tb.length) return 0;
  if (ta.join(" ") === tb.join(" ")) return 1;
  // Seniority must agree exactly: "Senior X" is not "Staff X".
  const sa = ta.filter((x) => SENIOR.test(x)).sort().join(" ");
  const sb = tb.filter((x) => SENIOR.test(x)).sort().join(" ");
  if (sa !== sb) return 0;
  const A = new Set(ta);
  const B = new Set(tb);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export const TITLE_MATCH_MIN = 0.8;

/** Best posting on a board for this title (and, on ties, the location), or null when nothing is close enough. */
export function matchPosting(job: Pick<ResolveRow, "title" | "location">, postings: JobPosting[]): JobPosting | null {
  let best: { p: JobPosting; s: number } | null = null;
  const loc = (job.location || "").toLowerCase();
  for (const p of postings) {
    let s = titleSimilarity(job.title, p.title);
    if (s < TITLE_MATCH_MIN) continue;
    if (loc && p.location && (loc.includes(p.location.toLowerCase()) || p.location.toLowerCase().includes(loc))) s += 0.01;
    if (p.remote) s += 0.005;
    if (!best || s > best.s) best = { p, s };
  }
  return best?.p ?? null;
}

/**
 * The URL to store as apply_url for a board posting, in a shape the form adapters can turn into the form:
 * Greenhouse boards hosted on the company's own site keep that URL plus ?gh_jid=<id> (the adapter then uses
 * the embeddable form on greenhouse.io); Workable postings always use apply.workable.com/<slug>/j/<code>/.
 */
export function canonicalApplyUrl(ats: BoardAts, slug: string, p: JobPosting): string {
  if (ats === "greenhouse") {
    try {
      const u = new URL(p.url);
      if (/(^|\.)greenhouse\.io$/.test(u.hostname) || u.searchParams.get("gh_jid") || !/^\d+$/.test(p.sourceId)) return p.url;
      u.searchParams.set("gh_jid", p.sourceId);
      return u.toString();
    } catch { return p.url; }
  }
  if (ats === "workable" && /^[A-Za-z0-9]+$/.test(p.sourceId)) return `https://apply.workable.com/${slug}/j/${p.sourceId}/`;
  return p.applyUrl ?? p.url;
}

/** True when the form adapters can derive the application form from this hit. */
export function hitIsAppliable(row: Pick<ResolveRow, "id" | "title" | "company" | "url" | "description">, ats: BoardAts, slug: string, applyUrl: string): boolean {
  return resolveFormUrl({ id: row.id, title: row.title, company: row.company, url: row.url, description: row.description, applyUrl, ats, atsCompany: slug }) !== null;
}

// ------------------------------------------------------------------ board access

const BOARD_API: Record<BoardAts, (slug: string) => string> = {
  greenhouse: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs`,
  lever: (s) => `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`,
  ashby: (s) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}`,
  workable: (s) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(s)}`,
  smartrecruiters: (s) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s)}/postings`,
};

function parseBoard(ats: BoardAts, raw: unknown, slug: string, company: string | null): JobPosting[] {
  const board = { slug, company };
  switch (ats) {
    case "greenhouse": return parseGreenhouse(raw, board);
    case "lever": return parseLever(raw, board);
    case "ashby": return parseAshby(raw, board);
    case "workable": return parseWorkable(raw, board);
    default: return [];
  }
}

/** Workable returns the account's display name: refuse a probed board whose name is a different company. */
function boardNameMismatch(ats: BoardAts, raw: unknown, company: string): boolean {
  if (ats !== "workable") return false;
  const name = (raw as { name?: unknown } | null)?.name;
  if (typeof name !== "string" || !name.trim()) return false;
  const a = normCompany(name).replace(/\s+/g, "");
  const b = normCompany(company).replace(/\s+/g, "");
  return !!a && !!b && !a.includes(b) && !b.includes(a);
}

// ------------------------------------------------------------------ resolver

interface Ctx {
  db: DB;
  http: Http;
  stats: ResolveStats;
  maxPageFetches: number;
  maxBoardRequests: number;
  probeTtlMs: number;
  nowMs: number;
  /** Per-call cache: "ats:slug" -> postings (null = no such board). */
  boards: Map<string, JobPosting[] | null>;
  /** ATS APIs that answered 429 in this call: not asked again until the next run. */
  throttled: Set<BoardAts>;
}

function learnBoard(c: Ctx, ats: AtsKind, slug: string, company: string | null): void {
  if (ats === "other") return;
  const dup = c.db.prepare("SELECT 1 FROM ats_boards WHERE ats = ? AND lower(slug) = lower(?)").get(ats, slug);
  if (dup) return;
  c.stats.boardsLearned += c.db.prepare("INSERT OR IGNORE INTO ats_boards (ats, slug, company, origin) VALUES (?, ?, ?, 'discovered')").run(ats, slug, company).changes;
}

/** Postings on a board, or null when it does not exist / is empty / is a different company. Cached per call and (negatives) in kv. */
async function boardPostings(c: Ctx, ats: BoardAts, slug: string, company: string, known: boolean): Promise<JobPosting[] | null> {
  const key = `${ats}:${slug.toLowerCase()}`;
  if (c.boards.has(key)) return c.boards.get(key)!;
  const kvKey = `resolve:board:${key}`;
  if (!known) {
    const prev = kvGet(c.db, kvKey);
    if (prev) {
      try {
        const p = JSON.parse(prev) as { ok: boolean; at: number };
        if (!p.ok && c.nowMs - p.at < c.probeTtlMs) {
          c.boards.set(key, null);
          return null;
        }
      } catch { /* re-probe */ }
    }
  }
  if (c.stats.boardRequests >= c.maxBoardRequests || c.throttled.has(ats)) return null; // budget / rate limit: not cached, try next run
  c.stats.boardRequests++;
  let postings: JobPosting[] | null = null;
  try {
    const raw = await c.http.json<unknown>(BOARD_API[ats](slug));
    if (!known && boardNameMismatch(ats, raw, company)) postings = null;
    else {
      const list = parseBoard(ats, raw, slug, company);
      postings = list.length ? list : null;
    }
  } catch (e) {
    if (e instanceof HttpError && e.status === 429) c.throttled.add(ats);
    // 404 (no such board) is the normal "no" answer; anything else is transient: do not cache.
    if (!(e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429)) {
      c.boards.set(key, null);
      return null;
    }
  }
  c.boards.set(key, postings);
  if (!known) kvSet(c.db, kvKey, JSON.stringify({ ok: !!postings, at: c.nowMs }));
  if (postings) learnBoard(c, ats, slug, company);
  return postings;
}

type Hit = { ats: BoardAts; slug: string; applyUrl: string; via: "link" | "board" };

/** Step 1: ATS links without network (job fields), then one GET of the posting page. */
async function linkStep(c: Ctx, row: ResolveRow): Promise<{ hit: Hit | null; boards: { ats: BoardAts; slug: string }[]; login: boolean }> {
  const boards: { ats: BoardAts; slug: string }[] = [];
  const consider = (urls: string[]): Hit | null => {
    const jobLevel: Hit[] = [];
    for (const u of urls) {
      const d = detectAtsFromUrl(u);
      if (!d || !RESOLVE_ATS.includes(d.ats as BoardAts)) continue;
      const ats = d.ats as BoardAts;
      if (!boards.some((b) => b.ats === ats && b.slug.toLowerCase() === d.slug.toLowerCase())) boards.push({ ats, slug: d.slug });
      if (d.jobId && hitIsAppliable(row, ats, d.slug, u)) jobLevel.push({ ats, slug: d.slug, applyUrl: u, via: "link" });
    }
    if (!jobLevel.length) return null;
    // Several different postings linked (e.g. "similar jobs"): only trust one whose board matches the company.
    const distinct = new Map(jobLevel.map((h) => [h.applyUrl.split("?")[0], h]));
    if (distinct.size === 1) return jobLevel[0];
    const slugs = slugCandidates(row.company);
    return jobLevel.find((h) => slugs.includes(h.slug.toLowerCase())) ?? null;
  };

  const local = consider([row.apply_url ?? "", row.url, ...extractAtsUrls(row.description ?? "")].filter(Boolean));
  if (local) return { hit: local, boards, login: false };

  const page = row.apply_url || row.url;
  let host = "";
  try { host = new URL(page).hostname; } catch { return { hit: null, boards, login: false }; }
  if (LOGIN_GATED_HOSTS.test(host)) return { hit: null, boards, login: true };
  if (c.stats.pageFetches >= c.maxPageFetches) return { hit: null, boards, login: false };
  c.stats.pageFetches++;
  let html = "";
  try {
    html = await c.http.text(page, { robots: true, headers: { Accept: "text/html,application/xhtml+xml" }, timeoutMs: 15_000 });
  } catch (e) {
    const login = e instanceof HttpError && (e.status === 401 || e.status === 403);
    if (!(e instanceof RobotsDisallowedError) && !(e instanceof HttpError)) log.warn(`resolve: page fetch failed for job ${row.id}`);
    return { hit: null, boards, login };
  }
  const found = consider(extractAtsUrls(html));
  if (found) return { hit: found, boards, login: false };
  return { hit: null, boards, login: LOGIN_WALL.test(html) };
}

/** Step 2: the company's board(s), then the posting with the same title. */
async function boardStep(c: Ctx, row: ResolveRow, fromLinks: { ats: BoardAts; slug: string }[]): Promise<Hit | null> {
  const tried = new Set<string>();
  const tryBoard = async (ats: BoardAts, slug: string, known: boolean): Promise<Hit | null> => {
    const k = `${ats}:${slug.toLowerCase()}`;
    if (tried.has(k)) return null;
    tried.add(k);
    const postings = await boardPostings(c, ats, slug, row.company, known);
    if (!postings) return null;
    const p = matchPosting(row, postings);
    if (!p) return null;
    const applyUrl = canonicalApplyUrl(ats, slug, p);
    return hitIsAppliable(row, ats, slug, applyUrl) ? { ats, slug, applyUrl, via: "board" } : null;
  };
  for (const b of fromLinks) {
    const h = await tryBoard(b.ats, b.slug, true);
    if (h) return h;
  }
  // Boards we already know for this company (seeded, discovered or learned earlier).
  const known = (c.db.prepare(`SELECT ats, slug, company FROM ats_boards WHERE active = 1 AND ats IN ('greenhouse','lever','ashby','workable')`).all() as { ats: BoardAts; slug: string; company: string | null }[])
    .filter((b) => (b.company && normCompany(b.company) === row.company_norm) || slugCandidates(row.company).includes(b.slug.toLowerCase()));
  for (const b of known) {
    const h = await tryBoard(b.ats, b.slug, true);
    if (h) return h;
  }
  if (known.length) return null; // the company's board is known and has no such posting: do not probe others
  for (const slug of slugCandidates(row.company)) {
    for (const ats of RESOLVE_ATS) {
      const h = await tryBoard(ats, slug, false);
      if (h) return h;
      if (c.boards.get(`${ats}:${slug}`)) return null; // board exists but no matching title: stop probing
    }
  }
  return null;
}

/**
 * Resolve open aggregator jobs (status scored/below_threshold, eligible, no ATS yet) to ATS postings.
 * Sets ats / apply_url / ats_company on success; marks the job 'duplicate' when the same company + role
 * (or the same ATS posting) is already queued through an ATS.
 */
export async function resolveAggregatorJobs(db: DB, http: Http, opts: ResolveOptions = {}): Promise<ResolveStats> {
  const nowMs = opts.nowMs ?? Date.now();
  const stats: ResolveStats = { considered: 0, resolved: 0, viaLink: 0, viaBoard: 0, duplicates: 0, loginWalled: 0, unresolved: 0, cached: 0, pageFetches: 0, boardRequests: 0, boardsLearned: 0 };
  const c: Ctx = {
    db, http, stats, nowMs,
    maxPageFetches: opts.maxPageFetches ?? 150,
    maxBoardRequests: opts.maxBoardRequests ?? 500,
    probeTtlMs: (opts.probeTtlDays ?? 14) * 86400000,
    boards: new Map(),
    throttled: new Set(),
  };
  const retryMs = (opts.retryDays ?? 3) * 86400000;
  const rows = db.prepare(
    `SELECT id, source, title, company, company_norm, role_norm, url, apply_url, description, location FROM jobs
     WHERE ats IS NULL AND eligible = 1 AND status IN ('scored','below_threshold')
     ORDER BY (status = 'scored') DESC, score DESC, first_seen_at DESC LIMIT ?`,
  ).all(opts.limit ?? 400) as ResolveRow[];

  const setAts = db.prepare("UPDATE jobs SET ats = ?, apply_url = ?, ats_company = ? WHERE id = ? AND ats IS NULL");
  const sameRole = db.prepare(
    "SELECT id FROM jobs WHERE id != ? AND ats IN ('greenhouse','lever','ashby','workable') AND status NOT IN ('duplicate') AND (dedupe_key = (SELECT dedupe_key FROM jobs WHERE id = ?) OR apply_url = ?) LIMIT 1",
  );
  const markDup = db.prepare("UPDATE jobs SET status = 'duplicate' WHERE id = ?");

  for (const row of rows) {
    const jobKey = `resolve:job:${row.id}`;
    const prev = kvGet(db, jobKey);
    if (prev) {
      try {
        const p = JSON.parse(prev) as { at: number };
        if (nowMs - p.at < retryMs) { stats.cached++; continue; }
      } catch { /* retry */ }
    }
    stats.considered++;
    let outcome = "none";
    try {
      const link = await linkStep(c, row);
      if (link.login) stats.loginWalled++;
      const hit = link.hit ?? (await boardStep(c, row, link.boards));
      if (hit) {
        learnBoard(c, hit.ats, hit.slug, row.company);
        const dup = sameRole.get(row.id, row.id, hit.applyUrl) as { id: number } | undefined;
        setAts.run(hit.ats, hit.applyUrl, hit.slug, row.id);
        if (dup) { markDup.run(row.id); stats.duplicates++; outcome = "duplicate"; }
        else { stats.resolved++; outcome = hit.via; }
        if (hit.via === "link") stats.viaLink++; else stats.viaBoard++;
      } else {
        stats.unresolved++;
        outcome = link.login ? "login" : "none";
      }
    } catch (e) {
      log.warn(`resolve: job ${row.id} failed: ${(e as Error).message}`);
      continue; // transient: not cached
    }
    // A job whose budget ran out mid-way is not cached as "none", so the next run picks it up.
    const exhausted = stats.boardRequests >= c.maxBoardRequests || stats.pageFetches >= c.maxPageFetches;
    if (outcome !== "none" || !exhausted) kvSet(db, jobKey, JSON.stringify({ at: nowMs, outcome, t: now() }));
  }
  return stats;
}
