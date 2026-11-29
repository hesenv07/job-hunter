import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { DB } from "../db/index.js";
import { getDb, now, kvGet } from "../db/index.js";
import { paths, ensureDataDirs } from "../config/paths.js";
import { loadSettings } from "../config/settings.js";
import { tryLoadFacts } from "../config/facts.js";
import type { CandidateProfile, JobPosting, ProfileFacts, Settings } from "../types.js";
import type { LlmClient } from "../llm/types.js";
import { getLlm } from "../llm/claudeCli.js";
import { isHalted, KilledError } from "../core/killswitch.js";
import { audit } from "../core/audit.js";
import { applyRetention } from "../core/retention.js";
import { log } from "../core/log.js";
import { canApplyMore, companyContactBlocked, isBlacklisted } from "../core/guards.js";
import { loadCvState, applyOverrides, normalizeProfile, type CvState } from "../cv/profile.js";
import { analyzeCv } from "../cv/analyze.js";
import { writeCoverLetter } from "../cv/letter.js";
import { ruleScore, llmScoreBatch, combine, type LlmScore } from "../match/score.js";
import { excludedTitle, isCoreRole } from "../match/titleFilter.js";
import { jobContentHash, profileSummary, sha } from "../match/compact.js";
import { cacheGet, cachePut, localDay, tokensToday } from "../llm/usage.js";
import { kvSet } from "../db/index.js";
import { siteFromJobText } from "../outreach/discover.js";
import { BudgetExceededError } from "../llm/types.js";
import { upsertJobs, rowToPosting, type JobRowDb } from "./jobsRepo.js";
import { fetchAllSources } from "../sources/index.js";
import { resolveAggregatorJobs, type ResolveStats } from "../sources/resolve.js";
import { createHttp } from "../sources/http.js";
import { applyToJob, canAutoApply } from "../apply/index.js";
import { runOutreach } from "../outreach/run.js";
import { processInbox } from "../mail/track.js";
import { getGmailAppPassword } from "../mail/secrets.js";
import { buildDailySummary, instantAlert } from "../notify/summary.js";
import { sendTelegram } from "../notify/telegram.js";
import { notify } from "../notify/macos.js";
import { bestContact, harvestContacts } from "../outreach/contacts.js";
import { normCompany } from "../core/normalize.js";
import { reportRelayOutcome, requestVerificationCode } from "../notify/verifyRelay.js";
import { VERIFY_NOT_DONE } from "../apply/engine.js";
import { answerOpenItems, type OpenItem } from "../apply/answerer.js";

export interface RunOptions {
  dryRun?: boolean;          // CLI --dry-run (OR'ed with settings.dryRun)
  noApply?: boolean;
  noEmail?: boolean;
  noInbox?: boolean;
  noNotify?: boolean;
  noLlm?: boolean;           // rule-based only (fast offline checks)
  sources?: string[];        // restrict sources
  profileOverride?: CandidateProfile; // e2e/testing without a CV
  ifDue?: boolean;           // launchd catch-up: only run if today's run hasn't happened and it's past schedule time
  llm?: LlmClient;
}

export interface RunStats {
  found: number; newJobs: number; scored: number; aboveThreshold: number; applied: number; dryRunApplied: number;
  needsFounder: number; failed: number; emailsSent: number; emailsDry: number; replies: number;
  perSource: Record<string, { count: number; ms: number; error?: string }>;
  /** Applications that could not be done automatically (reason in audit / applications.needs_reason). */
  skipped?: number;
  /** Apply phase stopped early because the LLM was unavailable; remaining jobs stay queued. */
  deferred?: boolean;
  /** Submit clicked, confirmation not detected (counts as applied for dedupe; never retried). */
  unconfirmed?: number;
  /** Aggregator jobs resolved to the employer's ATS posting this run. */
  resolve?: ResolveStats;
  /** Queued jobs (status scored, eligible) with an ATS form we can fill, and how many distinct companies they span. */
  atsQueue?: number; atsQueueCompanies?: number;
  cvScore?: number; llmScored?: number; llmCacheHits?: number; topMatches: { id: number; title: string; company: string; score: number; source: string; location: string; url: string }[];
}

/**
 * macOS: keep the Mac awake for the duration of a run. The first live run took 3.5 hours because the Mac
 * idle-slept between steps (every browser action then "timed out" on wake). caffeinate -w <pid> exits
 * by itself when this process ends. No-op elsewhere or when caffeinate is missing.
 */
function keepAwake(): ChildProcess | null {
  if (process.platform !== "darwin" || process.env.JOB_HUNTER_NO_CAFFEINATE === "1") return null;
  try {
    const c = spawn("/usr/bin/caffeinate", ["-i", "-m", "-s", "-w", String(process.pid)], { stdio: "ignore", detached: false });
    c.on("error", () => undefined);
    c.unref();
    return c;
  } catch { return null; }
}

function acquireLock(): boolean {
  ensureDataDirs();
  if (existsSync(paths.lock)) {
    const pid = Number(readFileSync(paths.lock, "utf8"));
    try { if (pid) { process.kill(pid, 0); return false; } } catch { /* stale */ }
  }
  writeFileSync(paths.lock, String(process.pid));
  return true;
}
function releaseLock() {
  try {
    const trash = join(paths.root, ".trash");
    mkdirSync(trash, { recursive: true });
    if (existsSync(paths.lock)) renameSync(paths.lock, join(trash, `run.lock-${Date.now()}`));
  } catch { /* ignore */ }
}

export function isDue(db: DB, s: Settings): boolean {
  const d = new Date();
  const sched = new Date(d);
  sched.setHours(s.scheduleHour, s.scheduleMinute, 0, 0);
  if (d < sched) return false;
  // Only runs started after today's scheduled time count (manual early-morning runs don't cancel the daily one).
  const r = db.prepare("SELECT id FROM runs WHERE started_at >= ? AND status IN ('ok','running') LIMIT 1").get(sched.toISOString());
  return !r;
}

export function isRunning(): boolean {
  if (!existsSync(paths.lock)) return false;
  const pid = Number(readFileSync(paths.lock, "utf8"));
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function runDaily(opts: RunOptions = {}): Promise<{ runId: number | null; status: string; stats: RunStats | null }> {
  const db = getDb();
  const settings = loadSettings();
  const halted = isHalted();
  if (halted.halted) {
    log.warn(`run skipped: ${halted.reason}`);
    return { runId: null, status: halted.reason === "paused" ? "paused" : "killed", stats: null };
  }
  if (opts.ifDue && !isDue(db, settings)) return { runId: null, status: "not_due", stats: null };
  if (!acquireLock()) return { runId: null, status: "already_running", stats: null };

  const dryRun = !!opts.dryRun || settings.dryRun;
  const awake = keepAwake();
  const runId = Number(db.prepare("INSERT INTO runs(started_at, dry_run, status) VALUES (?,?, 'running')").run(now(), dryRun ? 1 : 0).lastInsertRowid);
  const stats: RunStats = { found: 0, newJobs: 0, scored: 0, aboveThreshold: 0, applied: 0, dryRunApplied: 0, needsFounder: 0, failed: 0, emailsSent: 0, emailsDry: 0, replies: 0, perSource: {}, topMatches: [] };
  const saveStats = () => db.prepare("UPDATE runs SET stats_json = ? WHERE id = ?").run(JSON.stringify(stats), runId);
  audit(db, "run.start", { runId, dryRun, detail: { opts: { ...opts, llm: undefined, profileOverride: !!opts.profileOverride } } });
  log.info(`run ${runId} started (dryRun=${dryRun})`);

  const llm: LlmClient | null = opts.noLlm ? null : opts.llm ?? getLlm();
  let status = "ok";
  let error: string | null = null;
  try {
    // 1) CV -> profile -> report
    const { facts, error: factsError } = tryLoadFacts();
    if (factsError) log.warn(`facts: ${factsError}`);
    let cv: CvState | null = null;
    let profile: CandidateProfile | null = opts.profileOverride ? normalizeProfile(opts.profileOverride) : null;
    if (!profile) {
      if (!llm) throw new Error("no CV profile without LLM: pass a profile override");
      cv = await loadCvState(db, llm);
      if (cv) profile = cv.profile;
    }
    if (profile) profile = applyOverrides(profile, facts, settings);

    // 2) fetch
    const http = createHttp();
    const searchTerms = profile?.targetRoles ?? settings.targetRoles;
    const enabled: Record<string, boolean> = { ...settings.sources };
    if (opts.sources?.length) for (const k of Object.keys(enabled).concat(opts.sources)) enabled[k] = opts.sources.includes(k);
    const fetched = await fetchAllSources({ http, db, searchTerms }, enabled);
    stats.found = fetched.jobs.length;
    stats.perSource = fetched.perSource;
    const { inserted } = upsertJobs(db, fetched.jobs, runId);
    stats.newJobs = inserted.length;
    audit(db, "jobs.fetched", { runId, detail: { found: stats.found, new: stats.newJobs, perSource: fetched.perSource } });
    saveStats();

    if (!profile) {
      log.warn("no CV in data/cv — jobs fetched but not scored/applied");
      status = "ok";
    } else {
      // 3) score
      await scoreJobs(db, settings, profile, facts, llm, runId, stats);
      saveStats();

      // 3b) aggregator jobs -> the employer's own ATS posting (plain public GETs, cached, rate-limited)
      try {
        stats.resolve = await resolveAggregatorJobs(db, http);
        audit(db, "jobs.resolved", { runId, detail: { ...stats.resolve } });
        log.info(`resolved ${stats.resolve.resolved} aggregator jobs to an ATS (${stats.resolve.boardsLearned} boards learned)`);
      } catch (e) { log.warn(`ats resolution failed: ${(e as Error).message}`); }
      const q = atsQueue(db, settings.scoreThreshold);
      stats.atsQueue = q.jobs; stats.atsQueueCompanies = q.companies;
      saveStats();

      // CV report (after scoring so keyword demand uses today's matches)
      if (cv && llm !== undefined) {
        try {
          const rep = await analyzeCv(db, llm, { cvVersionId: cv.versionId, text: cv.text, pages: cv.pages, ext: cv.cv.ext, profile, runId, reviewEveryDays: settings.cvReviewEveryDays });
          stats.cvScore = rep.score;
        } catch (e) { log.warn(`cv analysis failed: ${(e as Error).message}`); }
      }

      // 4) apply
      if (!opts.noApply && settings.autoApplyEnabled) {
        await applyPhase(db, settings, profile, facts, cv, llm, runId, dryRun, stats);
        saveStats();
      }

      // 5) outreach
      if (!opts.noEmail && settings.outreachEnabled && facts && cv && llm) {
        const gmailReady = !!settings.gmailAddress && !!getGmailAppPassword(settings.gmailAddress);
        if (!gmailReady && !dryRun) log.warn("outreach skipped: Gmail not set up (npm run setup:gmail)");
        else {
          // Same bar as auto-apply (LLM confirmation is a soft signal, not a gate). Only jobs we cannot apply to
          // via an ATS form, and only those with a company site we can trust (given by the source, or the
          // company's own domain named in the posting): without one, discovery can never find an address.
          // 'email_queue': ATS forms that stopped at an e-mailed security code (Greenhouse): e-mail the company instead.
          const candidates = (db.prepare(`SELECT * FROM jobs WHERE ((status = 'scored' AND score >= ?) OR status = 'email_queue') AND eligible = 1 ORDER BY (status = 'email_queue') DESC, (score_llm IS NOT NULL) DESC, score DESC LIMIT 300`).all(settings.scoreThreshold) as JobRowDb[])
            .filter((j) => j.status === "email_queue" || !canAutoApply(jobForApply(j)))
            .map((j) => ({ jobId: j.id, company: j.company, companyUrl: j.company_url || siteFromJobText(j.company, j.description), title: j.title, description: j.description, url: j.url, score: j.score ?? 0 }))
            .filter((c) => !!c.companyUrl || !!bestContact(db, normCompany(c.company)))
            .slice(0, 60);
          const r = await runOutreach(db, llm, settings, { runId, dryRun, cvPath: cv.cv.path, cvVersionId: cv.versionId, profile, facts, candidates });
          stats.emailsSent = r.sent;
          stats.emailsDry = r.dryRun;
          audit(db, "outreach.summary", { runId, dryRun, detail: { candidates: candidates.length, sent: r.sent, dryRun: r.dryRun, followUps: r.followUps, skipped: r.skipped } });
        }
        saveStats();
      }
    }

    // 6) inbox
    if (!opts.noInbox && settings.gmailAddress && getGmailAppPassword(settings.gmailAddress) && llm) {
      try {
        const r = await processInbox(db, llm, {});
        stats.replies = r.replies; // human replies to our applications/outreach, not every inbox message
        for (const a of r.alerts) if (a.cls === "interview" || a.cls === "question") await instantAlert(db, a).catch(() => undefined);
      } catch (e) { log.warn(`inbox failed: ${(e as Error).message}`); }
    }
  } catch (e) {
    if (e instanceof KilledError) { status = "killed"; error = "kill switch"; }
    else { status = "error"; error = (e as Error).stack?.slice(0, 2000) ?? String(e); log.error(`run ${runId} failed`, { error: (e as Error).message }); }
  } finally {
    stats.topMatches = (db.prepare("SELECT id, title, company, score, source, location, url FROM jobs WHERE first_run_id = ? AND eligible = 1 AND score IS NOT NULL ORDER BY score DESC LIMIT 10").all(runId) as RunStats["topMatches"]);
    db.prepare("UPDATE runs SET finished_at = ?, status = ?, stats_json = ?, error = ? WHERE id = ?").run(now(), status, JSON.stringify(stats), error, runId);
    audit(db, "run.finish", { runId, dryRun, detail: { status, stats: { ...stats, perSource: undefined, topMatches: undefined } } });
    releaseLock();
    try { awake?.kill(); } catch { /* ignore */ }
  }
  try { applyRetention(); } catch { /* best effort */ }

  if (!opts.noNotify) await sendRunSummary(db, "run").catch((e) => log.warn(`summary failed: ${(e as Error).message}`));
  log.info(`run ${runId} finished: ${status}`);
  return { runId, status, stats };
}

export async function sendRunSummary(db: DB, kind: "run" | "evening"): Promise<{ text: string; html: string }> {
  const s = loadSettings();
  const sum = buildDailySummary(db, { kind });
  ensureDataDirs();
  writeFileSync(join(paths.summaries, `${new Date().toISOString().slice(0, 10)}-${kind}.txt`), sum.text, { mode: 0o600 });
  notify("Job Hunter", sum.text.split("\n").slice(0, 3).join(" · "));
  if (s.telegramEnabled) await sendTelegram(sum.html).catch((e) => log.warn(`telegram failed: ${(e as Error).message}`));
  return sum;
}

async function scoreJobs(db: DB, s: Settings, profile: CandidateProfile, facts: ProfileFacts | null, llm: LlmClient | null, runId: number, stats: RunStats) {
  const rows = db.prepare("SELECT * FROM jobs WHERE status = 'new'").all() as JobRowDb[];
  const upd = db.prepare("UPDATE jobs SET score = ?, score_rule = ?, score_llm = ?, score_reasons_json = ?, eligible = ?, status = ? WHERE id = ?");
  const refine: { row: JobRowDb; job: JobPosting; rule: ReturnType<typeof ruleScore>; hash: string }[] = [];
  for (const r of rows) {
    const job = rowToPosting(r);
    const bl = isBlacklisted(s, job);
    if (bl) { upd.run(0, 0, null, JSON.stringify([`blacklisted ${bl}`]), 0, "blacklisted", r.id); continue; }
    const rs = ruleScore(job, profile, s, facts);
    stats.scored++;
    const status = !rs.eligible ? "ineligible" : rs.score >= s.scoreThreshold ? "scored" : "below_threshold";
    upd.run(rs.score, rs.score, null, JSON.stringify(rs.reasons), rs.eligible ? 1 : 0, status, r.id);
  }
  // Founder: only jobs posted in the last MAX_JOB_AGE_DAYS (posted_at, else first_seen_at). Older ones are
  // skipped as 'stale' before any LLM token, application or e-mail is spent on them.
  const maxAge = s.maxJobAgeDays ?? MAX_JOB_AGE_DAYS;
  // Window widened (or posted_at corrected): jobs skipped as stale that are inside the window again go back.
  const staleRows = db.prepare(`SELECT id, posted_at, first_seen_at, score, eligible, score_reasons_json FROM jobs WHERE status = 'skipped' AND score_reasons_json LIKE '%"stale: %'`).all() as Pick<JobRowDb, "id" | "posted_at" | "first_seen_at" | "score" | "eligible" | "score_reasons_json">[];
  const restore = db.prepare("UPDATE jobs SET status = ?, score_reasons_json = ? WHERE id = ?");
  for (const r of staleRows) {
    if (isStale(r, Date.now(), maxAge)) continue;
    let reasons: string[] = [];
    try { reasons = JSON.parse(r.score_reasons_json ?? "[]"); } catch { /* ignore */ }
    restore.run(r.eligible === 1 && (r.score ?? 0) >= s.scoreThreshold ? "scored" : r.eligible === 1 ? "below_threshold" : "ineligible", JSON.stringify(reasons.filter((x) => !String(x).startsWith("stale: "))), r.id);
  }
  const open = db.prepare("SELECT id, posted_at, first_seen_at, score_reasons_json FROM jobs WHERE status IN ('scored','below_threshold')").all() as Pick<JobRowDb, "id" | "posted_at" | "first_seen_at" | "score_reasons_json">[];
  const markStale = db.prepare("UPDATE jobs SET status = 'skipped', score_reasons_json = ? WHERE id = ?");
  for (const r of open) {
    if (!isStale(r, Date.now(), maxAge)) continue;
    let reasons: string[] = [];
    try { reasons = JSON.parse(r.score_reasons_json ?? "[]"); } catch { /* ignore */ }
    markStale.run(JSON.stringify([`stale: posted more than ${maxAge} days ago`, ...reasons].slice(0, 8)), r.id);
  }
  // Founder: engineering roles only. Re-check EVERY open job's title (LLM-scored and older ones too), so a
  // change to excludeTitleKeywords also empties the queue of roles that are now excluded.
  excludeQueuedTitles(db, s);
  // Re-evaluate the open backlog (still listed in the last 14 days) with today's rules and threshold, so a
  // settings or scoring change takes effect on jobs found earlier too. Rules only: no LLM tokens.
  const backlogSince = new Date(Date.now() - 14 * 86400000).toISOString();
  const backlog = db.prepare("SELECT * FROM jobs WHERE status IN ('scored','below_threshold') AND last_seen_at >= ? AND first_run_id IS NOT ?").all(backlogSince, runId) as JobRowDb[];
  for (const r of backlog) {
    const job = rowToPosting(r);
    if (r.score_llm !== null) {
      const status = (r.score ?? 0) >= s.scoreThreshold ? "scored" : "below_threshold";
      if (status !== r.status) upd.run(r.score, r.score_rule, r.score_llm, r.score_reasons_json, r.eligible, status, r.id);
      continue;
    }
    if (isBlacklisted(s, job)) { upd.run(0, 0, null, JSON.stringify(["blacklisted"]), 0, "blacklisted", r.id); continue; }
    const rs = ruleScore(job, profile, s, facts);
    const status = !rs.eligible ? "ineligible" : rs.score >= s.scoreThreshold ? "scored" : "below_threshold";
    if (status !== r.status || rs.score !== r.score) upd.run(rs.score, rs.score, null, JSON.stringify(rs.reasons), rs.eligible ? 1 : 0, status, r.id);
  }
  // LLM shortlist (token budget). Backlog-aware: any rule-passing job seen in the last 14 days that the LLM has
  // not looked at yet, ACTIONABLE ones only (ATS form we can fill, or a company site for outreach), ordered
  // ATS-appliable first, then rule score, then freshness. Identical postings reuse the cached LLM score.
  const profileKey = jobContentHashProfile(profile);
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const poolRows = db.prepare(`SELECT * FROM jobs WHERE eligible = 1 AND score_llm IS NULL AND status IN ('scored','below_threshold') AND score >= ? AND last_seen_at >= ? ORDER BY score DESC, first_seen_at DESC LIMIT 2000`)
    .all(Math.max(0, s.scoreThreshold - 10), since) as JobRowDb[];
  const actionable = (r: JobRowDb): 0 | 1 | 2 => (canAutoApply(jobForApply(r)) ? 2 : r.company_url || siteFromJobText(r.company, r.description) ? 1 : 0);
  const pool = poolRows.map((r) => ({ r, a: actionable(r) })).filter((x) => x.a > 0)
    .sort((x, y) => y.a - x.a || (y.r.score ?? 0) - (x.r.score ?? 0) || y.r.first_seen_at.localeCompare(x.r.first_seen_at)).map((x) => x.r);
  const setHash = db.prepare("UPDATE jobs SET content_hash = ? WHERE id = ?");
  const applyLlm = (it: { row: JobRowDb; rule: ReturnType<typeof ruleScore> }, l: LlmScore) => {
    const c = combine(it.rule, l);
    const status = !c.eligible ? "ineligible" : c.score >= s.scoreThreshold ? "scored" : "below_threshold";
    upd.run(c.score, it.rule.score, l.score, JSON.stringify(c.reasons), c.eligible ? 1 : 0, status, it.row.id);
  };
  // Jobs actually sent to the LLM today (all runs of the local day), not "calls x 10".
  const dayKey = `llm_jobs_scored:${localDay()}`;
  const scoredToday = Number(kvGet(db, dayKey) ?? 0);
  let budgetLeft = Math.max(0, s.llmJobsPerDay - scoredToday);
  for (const r of pool) {
    const job = rowToPosting(r);
    const hash = r.content_hash ?? jobContentHash(job);
    if (!r.content_hash) setHash.run(hash, r.id);
    const rule = ruleScore(job, profile, s, facts);
    const cached = cacheGet<LlmScore>(db, `score:${hash}:${profileKey}`);
    if (cached) { applyLlm({ row: r, rule }, cached); stats.llmCacheHits = (stats.llmCacheHits ?? 0) + 1; continue; }
    if (budgetLeft-- > 0) refine.push({ row: r, job, rule, hash });
  }
  if (llm && refine.length) {
    const batches: (typeof refine)[] = [];
    for (let i = 0; i < refine.length; i += 10) batches.push(refine.slice(i, i + 10));
    let bi = 0;
    let stop = false;
    const worker = async () => {
      while (!stop && bi < batches.length) {
        const batch = batches[bi++];
        try {
          const res = await llmScoreBatch(llm, batch.map((x) => x.job), profile);
          kvSet(db, dayKey, String(Number(kvGet(db, dayKey) ?? 0) + batch.length));
          res.forEach((l, k) => {
            if (!l) return;
            cachePut(db, `score:${batch[k].hash}:${profileKey}`, l);
            applyLlm(batch[k], l);
          });
          stats.llmScored = (stats.llmScored ?? 0) + res.filter(Boolean).length;
        } catch (e) {
          if (e instanceof BudgetExceededError) { stop = true; log.warn("LLM budget reached: rules-only for the rest of the day"); }
          else log.warn(`llm batch scoring failed: ${(e as Error).message}`);
        }
      }
    };
    await Promise.all([worker(), worker()]);
  }
  stats.aboveThreshold = (db.prepare("SELECT COUNT(*) n FROM jobs WHERE first_run_id = ? AND status = 'scored'").get(runId) as { n: number }).n;
  audit(db, "jobs.scored", { runId, detail: { scored: stats.scored, refined: refine.length, cacheHits: stats.llmCacheHits ?? 0, aboveThreshold: stats.aboveThreshold } });
}

/** Mark open (scored / below_threshold) jobs whose title is an excluded non-engineering role as ineligible. Returns how many. */
export function excludeQueuedTitles(db: DB, s: Settings): number {
  const open = db.prepare("SELECT id, title, score_reasons_json FROM jobs WHERE status IN ('scored','below_threshold')").all() as Pick<JobRowDb, "id" | "title" | "score_reasons_json">[];
  const mark = db.prepare("UPDATE jobs SET status = 'ineligible', eligible = 0, score_reasons_json = ? WHERE id = ?");
  let n = 0;
  db.transaction(() => {
    for (const r of open) {
      const why = excludedTitle(r.title, s.excludeTitleKeywords ?? []);
      if (!why) continue;
      let reasons: string[] = [];
      try { reasons = JSON.parse(r.score_reasons_json ?? "[]"); } catch { /* ignore */ }
      mark.run(JSON.stringify([`role excluded: ${why}`, ...reasons.filter((x) => !x.startsWith("role excluded"))].slice(0, 8)), r.id);
      n++;
    }
  })();
  return n;
}

/** Founder rule: never apply to / e-mail about postings older than this. */
export const MAX_JOB_AGE_DAYS = 60;

/** Posted more than MAX_JOB_AGE_DAYS ago (posted_at when known and sane, else first_seen_at). */
export function isStale(r: { posted_at: string | null; first_seen_at: string }, nowMs = Date.now(), maxDays = MAX_JOB_AGE_DAYS): boolean {
  const posted = r.posted_at ? Date.parse(r.posted_at) : NaN;
  const t = Number.isFinite(posted) && posted <= nowMs + 86400000 ? posted : Date.parse(r.first_seen_at);
  return Number.isFinite(t) && nowMs - t > maxDays * 86400000;
}

function jobContentHashProfile(p: CandidateProfile): string {
  return sha(profileSummary(p));
}

/** ATS kinds with a form adapter. SmartRecruiters is fetched (outreach, stats) but its apply page is a bot-protected SPA: never queued. */
const APPLY_ATS_SQL = "'greenhouse','lever','ashby','workable'";

const APPLY_ATS = new Set(["greenhouse", "lever", "ashby", "workable"]);
/** Apply-queue order: has a form adapter, then core role, then the SQL order (LLM-confirmed, score, freshness). */
export function applyOrder(a: Pick<JobRowDb, "ats" | "title">, b: Pick<JobRowDb, "ats" | "title">): number {
  const ka = (APPLY_ATS.has(a.ats ?? "") ? 2 : 0) + (isCoreRole(a.title) ? 1 : 0);
  const kb = (APPLY_ATS.has(b.ats ?? "") ? 2 : 0) + (isCoreRole(b.title) ? 1 : 0);
  return kb - ka;
}

/** The auto-apply queue: open, eligible, above-threshold jobs whose application form we can fill. */
export function atsQueue(db: DB, threshold: number): { jobs: number; companies: number } {
  const rows = (db.prepare(`SELECT * FROM jobs WHERE status = 'scored' AND eligible = 1 AND score >= ? AND ats IN (${APPLY_ATS_SQL})`).all(threshold) as JobRowDb[])
    .filter((r) => canAutoApply(jobForApply(r)));
  return { jobs: rows.length, companies: new Set(rows.map((r) => r.company_norm)).size };
}

export function jobForApply(r: JobRowDb) {
  return {
    id: r.id, title: r.title, company: r.company, url: r.url, applyUrl: r.apply_url, ats: r.ats as JobPosting["ats"], atsCompany: r.ats_company, description: r.description,
    location: r.location, remote: r.remote === null ? null : !!r.remote, salaryMin: r.salary_min, salaryMax: r.salary_max, salaryCurrency: r.salary_currency, source: r.source,
  };
}

async function applyPhase(db: DB, s: Settings, profile: CandidateProfile, facts: ProfileFacts | null, cv: CvState | null, llm: LlmClient | null, runId: number, dryRun: boolean, stats: RunStats) {
  if (!facts || !cv) {
    log.warn("auto-apply skipped: needs CV and profile-facts.yaml");
    return;
  }
  // Founder: high volume. LLM confirmation is a soft signal (LLM-confirmed jobs go first, and a job the LLM
  // judged ineligible is already out), never a gate: rule-passing jobs are applied to when the LLM budget is out.
  // Jobs with a form adapter first, so the row cap is never eaten by ones we cannot apply to (SmartRecruiters,
  // aggregators); within those, the founder's core roles (Software/Frontend/Backend/Full-stack Engineer, Tech Lead,
  // Engineering Manager, AI Engineer, Architect) go first. Stable sort keeps the SQL order inside each group.
  const candidates = (db.prepare(`SELECT * FROM jobs WHERE status = 'scored' AND eligible = 1 AND score >= ? ORDER BY (ats IN (${APPLY_ATS_SQL})) DESC, (score_llm IS NOT NULL) DESC, score DESC, first_seen_at DESC LIMIT 1000`).all(s.scoreThreshold) as JobRowDb[])
    .sort(applyOrder)
    // With the code relay on, Greenhouse forms (which may stop for an e-mailed code and wait up to 10 min for
    // the founder) go last, one at a time, so the other applications never wait.
    .sort((a, b) => (s.verificationRelay ? Number(a.ats === "greenhouse") - Number(b.ats === "greenhouse") : 0));
  // One code request at a time (applications run sequentially); the founder answers "<Company> <code>".
  let relayUsed = false;
  const relay = s.verificationRelay ? (j: { company: string; title: string }) => { relayUsed = true; return requestVerificationCode(db, j); } : undefined;
  const mapCache = { get: (k: string) => cacheGet<unknown>(db, k), put: (k: string, v: unknown) => cachePut(db, k, v) };
  const insApp = db.prepare(`INSERT INTO applications(job_id, company_norm, role_norm, cv_version_id, run_id, method, status, dry_run, cover_letter, answers_json, screenshots_json, needs_reason, error, created_at, submitted_at, updated_at)
    VALUES (?,?,?,?,?,'ats',?,?,?,?,?,?,?,?,?,?)`);
  let planned = 0;
  // Companies touched in THIS run: a dry run mimics the company cooldown a live submit would start, and a
  // company whose form parked as needs_founder is not retried with its other roles today (same questions).
  const touched = new Set<string>();
  // LLM availability: answering forms needs the LLM (mapping, essays). When the daily budget is spent or the
  // LLM errors, the apply phase STOPS and jobs stay 'scored' for the next run: never skipped for that reason.
  const health = { failed: false, reason: "" };
  const trackedLlm: LlmClient | null = llm ? {
    name: llm.name,
    json: async <T>(req: Parameters<LlmClient["json"]>[0]): Promise<T> => {
      try { return await llm.json<T>(req); } catch (e) { health.failed = true; health.reason = String((e as Error)?.message ?? e).slice(0, 160); throw e; }
    },
  } : null;
  const budgetOut = () => s.llmDailyTokenBudget > 0 && tokensToday(db) >= s.llmDailyTokenBudget;
  for (const r of candidates) {
    if (isHalted().halted) throw new KilledError();
    const job = jobForApply(r);
    if (!canAutoApply(job)) continue;
    if (llm && budgetOut()) {
      log.warn("apply phase stopped: LLM token budget for today is spent; remaining jobs stay queued for the next run");
      audit(db, "apply.deferred", { runId, detail: { reason: "llm_budget_spent" } });
      stats.deferred = true;
      break;
    }
    health.failed = false; health.reason = "";
    if (!dryRun && !canApplyMore(db, s)) break;
    if (dryRun && planned >= s.caps.applicationsPerDay) break;
    const blocked = companyContactBlocked(db, r.company, r.title, s.caps.sameCompanyCooldownDays);
    if (blocked) {
      // Same role already applied: done for good. Company cooldown: the job stays queued (other role, later).
      if (blocked === "already_applied_same_role") db.prepare("UPDATE jobs SET status = 'skipped' WHERE id = ?").run(r.id);
      audit(db, "apply.skip", { runId, target: `${r.company} — ${r.title}`, detail: { reason: blocked } });
      continue;
    }
    if (touched.has(r.company_norm)) { audit(db, "apply.skip", { runId, target: `${r.company} — ${r.title}`, detail: { reason: "company_already_in_run" } }); continue; }
    planned++;
    // One letter per company + role + CV version + rules (reused across reposts/sources). Written LAZILY:
    // only when the form has a required cover-letter / "why us" field (most forms do not; token budget).
    const letterKey = `letter:${r.company_norm}|${r.role_norm}|${cv.versionId}|${sha(JSON.stringify([facts.writing_rules ?? [], facts.forbidden_claims ?? []]))}`; // rules change => new letter
    const cachedLetter = cacheGet<string>(db, letterKey) ?? "";
    const coverLetterProvider = async (): Promise<string> => {
      let letter: string;
      try { letter = await writeCoverLetter(llm, r, profile, cv.text, facts); }
      catch (e) { if (e instanceof BudgetExceededError) letter = await writeCoverLetter(null, r, profile, cv.text, facts); else throw e; }
      cachePut(db, letterKey, letter);
      return letter;
    };
    audit(db, "apply.attempt", { runId, dryRun, target: `${r.company} — ${r.title}`, detail: { jobId: r.id, ats: r.ats, score: r.score } });
    let res;
    try {
      const openAnswerer = (items: OpenItem[]) => answerOpenItems(items, {
        llm: trackedLlm, profile, facts, cvText: cv.text, company: r.company, job: { title: r.title, description: r.description, location: r.location },
        cache: mapCache, cacheScope: `${r.company_norm}|${cv.versionId}|${sha(JSON.stringify([facts.writing_rules ?? [], facts.forbidden_claims ?? []]))}`,
      });
      res = await applyToJob({ job, facts, cvPath: cv.cv.path, coverLetter: cachedLetter, coverLetterProvider, mapCache, openAnswerer, verificationRelay: relay, dryRun, screenshotDir: paths.screenshots, browserChannel: s.browserChannel, llm: trackedLlm ?? undefined });
    } catch (e) {
      if (e instanceof KilledError) throw e;
      res = { status: "failed" as const, reason: (e as Error).message.slice(0, 300), screenshots: [], answers: {}, unanswered: [], formUrl: r.apply_url ?? r.url, pageEmails: [] as string[] };
    }
    // Hiring contacts printed in the job post or on the ATS page (public sources only).
    try {
      harvestContacts(db, r.company, r.description, "job_text", r.url);
      harvestContacts(db, r.company, (res.pageEmails ?? []).join(" "), "ats_page", res.formUrl);
    } catch (e) { log.warn(`contacts: ${(e as Error).message}`); }
    const t = now();
    // Unanswered only because the LLM was unavailable (budget, error, timeout): not the job's fault.
    if (health.failed && res.status === "needs_founder" && /not answerable/.test(res.reason ?? "")) {
      insApp.run(r.id, r.company_norm, r.role_norm, cv.versionId, runId, "failed", dryRun ? 1 : 0, null, JSON.stringify(res.answers ?? {}), "[]", null,
        `deferred: LLM unavailable (${health.reason})`.slice(0, 300), t, null, t);
      audit(db, "apply.deferred", { runId, dryRun, target: `${r.company} — ${r.title}`, detail: { jobId: r.id, reason: health.reason } });
      log.warn(`apply phase stopped: LLM unavailable (${health.reason}); jobs stay queued`);
      stats.deferred = true;
      break;
    }
    const letter = ("coverLetterUsed" in res ? res.coverLetterUsed : undefined) ?? cachedLetter;
    // Founder: no hand-offs. What cannot be done automatically (captcha, false attestation, legal terms,
    // form not found, a question nothing truthful answers) is SKIPPED with the reason kept for the audit,
    // never queued for him.
    const appStatus = res.status === "needs_founder" ? "skipped" : res.status;
    insApp.run(r.id, r.company_norm, r.role_norm, cv.versionId, runId, appStatus, dryRun ? 1 : 0, letter || null, JSON.stringify(res.answers ?? {}),
      JSON.stringify((res.screenshots ?? []).map((p: string) => p.split("/").pop())), res.status === "needs_founder" ? res.reason ?? null : null,
      res.status === "failed" ? res.reason ?? null : null, t, res.status === "submitted" || res.status === "dry_run" || res.status === "unconfirmed" ? t : null, t);
    // A technical failure (network, browser) gets one more try on a later run; then the job is dropped.
    const priorFails = res.status === "failed" ? (db.prepare("SELECT COUNT(*) n FROM applications WHERE job_id = ? AND status = 'failed'").get(r.id) as { n: number }).n : 0;
    // Security-code step not completed (no code from the founder within 10 min, or relay off/failed): the form
    // was NOT submitted. The job goes to the outreach flow (cold e-mail with the CV, normal caps) instead.
    const verifyQueue = res.status === "needs_founder" && res.reason === VERIFY_NOT_DONE;
    if (relayUsed) {
      relayUsed = false;
      await reportRelayOutcome(r.company, res.status === "submitted", res.status === "submitted" ? undefined : verifyQueue ? "kod vaxtında gəlmədi, şirkətə e-poçt göndəriləcək" : res.reason);
    }
    const jobStatus = res.status === "submitted" || res.status === "unconfirmed" ? "applied" : res.status === "dry_run" ? "scored"
      : verifyQueue ? "email_queue" : res.status === "failed" && priorFails < 2 ? "scored" : "skipped";
    db.prepare("UPDATE jobs SET status = ? WHERE id = ?").run(jobStatus, r.id);
    if (res.status === "submitted") { stats.applied++; db.prepare("UPDATE companies SET last_applied_at = ? WHERE name_norm = ?").run(t, r.company_norm); }
    if (res.status === "dry_run") stats.dryRunApplied++;
    if (res.status === "needs_founder") stats.skipped = (stats.skipped ?? 0) + 1;
    if (res.status === "needs_founder" || res.status === "dry_run" || res.status === "submitted" || res.status === "unconfirmed") touched.add(r.company_norm);
    if (res.status === "failed") stats.failed++;
    if (res.status === "unconfirmed") stats.unconfirmed = (stats.unconfirmed ?? 0) + 1;
    audit(db, `apply.${appStatus}`, { runId, dryRun, target: `${r.company} — ${r.title}`, detail: { jobId: r.id, reason: res.reason ?? null, formUrl: res.formUrl } });
  }
  void kvGet;
}
