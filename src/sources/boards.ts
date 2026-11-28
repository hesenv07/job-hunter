// ATS board registry: seed list, discovery from aggregator jobs, health tracking.
// Only touches the app's own local ats_boards table (additive upserts, no deletes).
import type { DB } from "../db/index.js";
import { now } from "../db/index.js";
import type { AtsKind, JobPosting } from "../types.js";
import { SEEDS } from "./seeds.js";

export type BoardAts = Exclude<AtsKind, "other">;

export interface Board {
  id: number;
  ats: BoardAts;
  slug: string;
  company: string | null;
  origin: "seed" | "discovered";
  failures: number;
  lastFetchedAt: string | null;
}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const RESERVED = new Set(["embed", "j", "api", "jobs", "job", "careers", "oauth", "v1", "www", "static", "assets", "favicon.ico"]);
const FAILURE_LIMIT = 5;

function okSlug(s: string | undefined | null): s is string {
  return !!s && SLUG.test(s) && !RESERVED.has(s.toLowerCase());
}

/**
 * Recognise a public ATS job/board URL. Returns the board slug (and job id when present), or null.
 * Greenhouse/Lever/Workable slugs are lower-cased; Ashby/SmartRecruiters keep their case.
 */
export function detectAtsFromUrl(url: string | null | undefined): { ats: AtsKind; slug: string; jobId?: string } | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split("/").filter(Boolean);

  // Greenhouse: boards.greenhouse.io/<slug>/jobs/<id>, job-boards[.eu].greenhouse.io/<slug>/jobs/<id>, embed form ?for=<slug>&token=<id>
  if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(host)) {
    if (seg[0] === "embed") {
      const slug = u.searchParams.get("for");
      if (!okSlug(slug)) return null;
      const token = u.searchParams.get("token");
      return { ats: "greenhouse", slug: slug.toLowerCase(), ...(token ? { jobId: token } : {}) };
    }
    if (!okSlug(seg[0])) return null;
    const jobId = seg[1] === "jobs" && /^\d+$/.test(seg[2] ?? "") ? seg[2] : undefined;
    return { ats: "greenhouse", slug: seg[0].toLowerCase(), ...(jobId ? { jobId } : {}) };
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(host)) {
    if (!okSlug(seg[0])) return null;
    return { ats: "lever", slug: seg[0].toLowerCase(), ...(seg[1] && /^[0-9a-f-]{8,}$/i.test(seg[1]) ? { jobId: seg[1] } : {}) };
  }
  if (host === "jobs.ashbyhq.com") {
    if (!okSlug(seg[0])) return null;
    return { ats: "ashby", slug: seg[0], ...(seg[1] && /^[0-9a-f-]{8,}$/i.test(seg[1]) ? { jobId: seg[1] } : {}) };
  }
  if (host === "apply.workable.com") {
    if (!okSlug(seg[0])) return null; // "j" (job-only link, board unknown) is reserved => null
    return { ats: "workable", slug: seg[0].toLowerCase(), ...(seg[1] === "j" && seg[2] ? { jobId: seg[2] } : {}) };
  }
  if (host.endsWith(".workable.com") && host !== "www.workable.com") {
    const slug = host.split(".")[0];
    return okSlug(slug) ? { ats: "workable", slug: slug.toLowerCase() } : null;
  }
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") {
    if (!okSlug(seg[0])) return null;
    return { ats: "smartrecruiters", slug: seg[0], ...(seg[1] && /^\d{6,}/.test(seg[1]) ? { jobId: seg[1] } : {}) };
  }
  return null;
}

const URL_IN_TEXT =
  /https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/[^\s"'<>)\]]+|https?:\/\/jobs(?:\.eu)?\.lever\.co\/[^\s"'<>)\]]+|https?:\/\/jobs\.ashbyhq\.com\/[^\s"'<>)\]]+|https?:\/\/apply\.workable\.com\/[^\s"'<>)\]]+|https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/[^\s"'<>)\]]+/gi;

/** Insert boards found in aggregator jobs (applyUrl, url, description). Returns the number of NEW boards. */
export function discoverBoardsFromJobs(db: DB, jobs: JobPosting[]): number {
  const found = new Map<string, { ats: AtsKind; slug: string; company: string | null }>();
  const add = (url: string | null | undefined, company: string | null) => {
    const d = detectAtsFromUrl(url);
    if (!d || d.ats === "other") return;
    const key = `${d.ats}:${d.slug.toLowerCase()}`;
    const prev = found.get(key);
    if (!prev || (!prev.company && company)) found.set(key, { ats: d.ats, slug: d.slug, company: company || prev?.company || null });
  };
  for (const j of jobs) {
    add(j.applyUrl, j.company);
    add(j.url, j.company);
    for (const m of (j.description ?? "").matchAll(URL_IN_TEXT)) add(m[0].replace(/[.,;:]+$/, ""), null);
  }
  const ins = db.prepare("INSERT OR IGNORE INTO ats_boards (ats, slug, company, origin) VALUES (?, ?, ?, 'discovered')");
  let added = 0;
  db.transaction(() => {
    for (const b of found.values()) {
      // Case-insensitive duplicate guard (UNIQUE is case-sensitive).
      const dup = db.prepare("SELECT 1 FROM ats_boards WHERE ats = ? AND lower(slug) = lower(?)").get(b.ats, b.slug);
      if (!dup) added += ins.run(b.ats, b.slug, b.company).changes;
    }
  })();
  return added;
}

/** Upsert the verified seed list. Never reactivates a board that was deactivated for failures. Returns NEW rows. */
export function seedBoards(db: DB): number {
  const exists = db.prepare("SELECT 1 FROM ats_boards WHERE ats = ? AND slug = ?");
  const ins = db.prepare(
    "INSERT INTO ats_boards (ats, slug, company, origin) VALUES (?, ?, ?, 'seed') ON CONFLICT(ats, slug) DO UPDATE SET company = COALESCE(ats_boards.company, excluded.company)",
  );
  let added = 0;
  db.transaction(() => {
    for (const s of SEEDS) {
      if (!exists.get(s.ats, s.slug)) added++;
      ins.run(s.ats, s.slug, s.company);
    }
  })();
  return added;
}

/** Active boards, least-recently fetched first so a capped run rotates through all of them. */
export function activeBoards(db: DB, ats?: BoardAts): Board[] {
  return db
    .prepare(
      `SELECT id, ats, slug, company, origin, failures, last_fetched_at AS lastFetchedAt
       FROM ats_boards WHERE active = 1 ${ats ? "AND ats = ?" : ""}
       ORDER BY (last_fetched_at IS NOT NULL), last_fetched_at ASC, id ASC`,
    )
    .all(...(ats ? [ats] : [])) as Board[];
}

/** Record a fetch outcome; deactivates a board after 5 consecutive failures. */
export function markBoardResult(db: DB, id: number, ok: boolean): void {
  if (ok) db.prepare("UPDATE ats_boards SET failures = 0, last_fetched_at = ? WHERE id = ?").run(now(), id);
  else
    db.prepare("UPDATE ats_boards SET failures = failures + 1, active = CASE WHEN failures + 1 >= ? THEN 0 ELSE active END, last_fetched_at = ? WHERE id = ?").run(
      FAILURE_LIMIT,
      now(),
      id,
    );
}

/** Seeds as Board-like entries for runs without a database. */
export function seedBoardList(ats: BoardAts): { ats: BoardAts; slug: string; company: string | null }[] {
  return SEEDS.filter((s) => s.ats === ats).map((s) => ({ ats: s.ats, slug: s.slug, company: s.company }));
}
