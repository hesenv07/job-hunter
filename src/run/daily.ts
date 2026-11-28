import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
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
import { jobContentHash, profileSummary, sha } from "../match/compact.js";
import { cacheGet, cachePut, localDay } from "../llm/usage.js";
import { BudgetExceededError } from "../llm/types.js";
import { upsertJobs, rowToPosting, type JobRowDb } from "./jobsRepo.js";
import { fetchAllSources } from "../sources/index.js";
import { createHttp } from "../sources/http.js";
import { applyToJob, canAutoApply } from "../apply/index.js";
import { runOutreach } from "../outreach/run.js";
import { processInbox } from "../mail/track.js";
import { getGmailAppPassword } from "../mail/secrets.js";
import { buildDailySummary, instantAlert } from "../notify/summary.js";
import { sendTelegram } from "../notify/telegram.js";
import { notify } from "../notify/macos.js";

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
  cvScore?: number; llmScored?: number; llmCacheHits?: number; topMatches: { id: number; title: string; company: string; score: number; source: string; location: string; url: string }[];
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
          const candidates = (db.prepare(`SELECT * FROM jobs WHERE status IN ('scored') AND eligible = 1 AND score >= ? AND score_llm IS NOT NULL ORDER BY score DESC LIMIT 60`).all(settings.scoreThreshold) as JobRowDb[])
            .filter((j) => !canAutoApply(jobForApply(j)))
            .map((j) => ({ jobId: j.id, company: j.company, companyUrl: j.company_url, title: j.title, description: j.description, url: j.url, score: j.score ?? 0 }));
          const r = await runOutreach(db, llm, settings, { runId, dryRun, cvPath: cv.cv.path, cvVersionId: cv.versionId, profile, facts, candidates });
          stats.emailsSent = r.sent;
          stats.emailsDry = r.dryRun;
        }
        saveStats();
      }
    }

    // 6) inbox
    if (!opts.noInbox && settings.gmailAddress && getGmailAppPassword(settings.gmailAddress) && llm) {
      try {
        const r = await processInbox(db, llm, {});
        stats.replies = r.processed;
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
  // LLM shortlist (token budget): jobs that PASSED all rules, first seen in the last 3 days, not yet LLM-scored,
  // top N by rule score. Identical postings (same content hash, same profile) reuse the cached LLM score.
  const profileKey = jobContentHashProfile(profile);
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const pool = db.prepare(`SELECT * FROM jobs WHERE eligible = 1 AND score_llm IS NULL AND status IN ('scored','below_threshold') AND score >= ? AND first_seen_at >= ? ORDER BY score DESC LIMIT 500`)
    .all(s.scoreThreshold - 15, since) as JobRowDb[];
  const setHash = db.prepare("UPDATE jobs SET content_hash = ? WHERE id = ?");
  const applyLlm = (it: { row: JobRowDb; rule: ReturnType<typeof ruleScore> }, l: LlmScore) => {
    const c = combine(it.rule, l);
    const status = !c.eligible ? "ineligible" : c.score >= s.scoreThreshold ? "scored" : "below_threshold";
    upd.run(c.score, it.rule.score, l.score, JSON.stringify(c.reasons), c.eligible ? 1 : 0, status, it.row.id);
  };
  const scoredToday = (db.prepare("SELECT COUNT(*) n FROM llm_usage WHERE day = ? AND stage = 'scoring'").get(localDay()) as { n: number }).n * 10;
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

function jobContentHashProfile(p: CandidateProfile): string {
  return sha(profileSummary(p));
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
  // With an LLM available, only act on jobs whose score the LLM confirmed (rules alone over-match).
  const confirmed = llm ? "AND score_llm IS NOT NULL" : "";
  const candidates = db.prepare(`SELECT * FROM jobs WHERE status = 'scored' AND eligible = 1 AND score >= ? ${confirmed} ORDER BY score DESC LIMIT 200`).all(s.scoreThreshold) as JobRowDb[];
  const insApp = db.prepare(`INSERT INTO applications(job_id, company_norm, role_norm, cv_version_id, run_id, method, status, dry_run, cover_letter, answers_json, screenshots_json, needs_reason, error, created_at, submitted_at, updated_at)
    VALUES (?,?,?,?,?,'ats',?,?,?,?,?,?,?,?,?,?)`);
  let planned = 0;
  for (const r of candidates) {
    if (isHalted().halted) throw new KilledError();
    const job = jobForApply(r);
    if (!canAutoApply(job)) continue;
    if (!dryRun && !canApplyMore(db, s)) break;
    if (dryRun && planned >= s.caps.applicationsPerDay) break;
    const blocked = companyContactBlocked(db, r.company, r.title, s.caps.sameCompanyCooldownDays);
    if (blocked) { db.prepare("UPDATE jobs SET status = 'skipped' WHERE id = ?").run(r.id); audit(db, "apply.skip", { runId, target: `${r.company} — ${r.title}`, detail: { reason: blocked } }); continue; }
    planned++;
    // one letter per company + role + CV version (reused across reposts/sources)
    const letterKey = `letter:${r.company_norm}|${r.role_norm}|${cv.versionId}|${sha(JSON.stringify([facts.writing_rules ?? [], facts.forbidden_claims ?? []]))}`; // rules change => new letter
    let letter = cacheGet<string>(db, letterKey);
    if (!letter) {
      try { letter = await writeCoverLetter(llm, r, profile, cv.text, facts); }
      catch (e) { if (e instanceof BudgetExceededError) letter = await writeCoverLetter(null, r, profile, cv.text, facts); else throw e; }
      cachePut(db, letterKey, letter);
    }
    audit(db, "apply.attempt", { runId, dryRun, target: `${r.company} — ${r.title}`, detail: { jobId: r.id, ats: r.ats, score: r.score } });
    let res;
    try {
      res = await applyToJob({ job, facts, cvPath: cv.cv.path, coverLetter: letter, dryRun, screenshotDir: paths.screenshots, browserChannel: s.browserChannel, llm: llm ?? undefined });
    } catch (e) {
      if (e instanceof KilledError) throw e;
      res = { status: "failed" as const, reason: (e as Error).message.slice(0, 300), screenshots: [], answers: {}, unanswered: [], formUrl: r.apply_url ?? r.url };
    }
    const t = now();
    insApp.run(r.id, r.company_norm, r.role_norm, cv.versionId, runId, res.status, dryRun ? 1 : 0, letter, JSON.stringify(res.answers ?? {}),
      JSON.stringify((res.screenshots ?? []).map((p: string) => p.split("/").pop())), res.status === "needs_founder" ? res.reason ?? null : null,
      res.status === "failed" ? res.reason ?? null : null, t, res.status === "submitted" || res.status === "dry_run" || res.status === "unconfirmed" ? t : null, t);
    const jobStatus = res.status === "submitted" || res.status === "unconfirmed" ? "applied" : res.status === "needs_founder" ? "needs_founder" : res.status === "dry_run" ? "scored" : "skipped";
    db.prepare("UPDATE jobs SET status = ? WHERE id = ?").run(jobStatus, r.id);
    if (res.status === "submitted") { stats.applied++; db.prepare("UPDATE companies SET last_applied_at = ? WHERE name_norm = ?").run(t, r.company_norm); }
    if (res.status === "dry_run") stats.dryRunApplied++;
    if (res.status === "needs_founder") stats.needsFounder++;
    if (res.status === "failed") stats.failed++;
    if (res.status === "unconfirmed") stats.needsFounder++;
    audit(db, `apply.${res.status}`, { runId, dryRun, target: `${r.company} — ${r.title}`, detail: { jobId: r.id, reason: res.reason ?? null, formUrl: res.formUrl } });
  }
  void kvGet;
}
