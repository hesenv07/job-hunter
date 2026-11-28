import type { DB } from "../db/index.js";
import { now } from "../db/index.js";
import type { CandidateProfile, CvIssue, CvReport } from "../types.js";
import type { LlmClient } from "../llm/types.js";
import { untrusted } from "../llm/untrusted.js";
import { SKILL_VOCAB, containsSkill } from "./skills.js";
import { computeFeedback, feedbackInsights } from "./feedback.js";
import { readCvContext } from "./extract.js";
import { cacheGet, cachePut } from "../llm/usage.js";
import { STYLE_RULES } from "../core/style.js";

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const WEAK = /\b(responsible for|worked on|helped( with)?|participated in|involved in|assisted( with)?|duties included|tasked with|in charge of)\b/i;
const BULLET = /^\s*([•●▪◦‣\-*–]|\d+[.)])\s+/;

export interface RuleInput { text: string; pages: number | null; ext: string }

/** Deterministic checks. Pure function: unit tested. */
export function ruleChecks({ text, pages, ext }: RuleInput): CvIssue[] {
  const issues: CvIssue[] = [];
  const words = text.split(/\s+/).filter(Boolean).length;
  const lower = text.toLowerCase();

  // --- ATS parse ---
  if (words < 120) {
    issues.push({ severity: "high", category: "ats_parse", message: `Only ${words} words could be extracted from the CV file.`, suggestion: "The CV is probably an image or scanned PDF. Export it as a text-based PDF (from Word/Google Docs) so ATS systems can read it." });
  }
  const bad = (text.match(/[�-]/g) ?? []).length;
  if (bad > 5) issues.push({ severity: "high", category: "ats_parse", message: `${bad} unreadable characters (icons/special fonts) in the extracted text.`, suggestion: "Replace icon fonts and decorative glyphs with plain text labels (e.g. 'Email:', 'Phone:')." });
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const shortLines = lines.filter((l) => l.split(/\s+/).length <= 2).length;
  if (lines.length > 40 && shortLines / lines.length > 0.45) {
    issues.push({ severity: "medium", category: "ats_parse", message: "Many very short lines: the layout looks multi-column or table-based, which ATS parsers often scramble.", suggestion: "Use a single-column layout without tables/text boxes; keep section headings as plain text." });
  }
  if (![".pdf", ".docx"].includes(ext)) issues.push({ severity: "medium", category: "ats_parse", message: `CV file type ${ext} is not accepted by most application forms.`, suggestion: "Keep a PDF (text-based) version in data/cv/." });
  for (const h of [["experience", /\b(experience|employment|work history)\b/i], ["education", /\b(education|university|degree|bachelor|master)\b/i], ["skills", /\b(skills|technologies|tech stack|competencies)\b/i]] as const) {
    if (!h[1].test(text)) issues.push({ severity: "medium", category: "ats_parse", message: `No recognizable "${h[0]}" section heading.`, suggestion: `Add a clear standard heading "${h[0][0].toUpperCase() + h[0].slice(1)}" so ATS can map the section.` });
  }

  // --- contact ---
  if (!/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) issues.push({ severity: "high", category: "contact", message: "No email address found in the CV text.", suggestion: "Put your email in the header as plain text (not only as an icon/link)." });
  if (!/\+?\d[\d\s().-]{7,}\d/.test(text)) issues.push({ severity: "medium", category: "contact", message: "No phone number found.", suggestion: "Add a phone number with country code, e.g. +994 …" });
  if (!/linkedin\.com\/in\//i.test(text)) issues.push({ severity: "low", category: "contact", message: "No LinkedIn profile URL.", suggestion: "Add your full LinkedIn URL (linkedin.com/in/…) in the header." });
  if (!/\b(remote|relocat|based in|located in|[A-Z][a-z]+,\s*[A-Z][a-z]+)/.test(text)) issues.push({ severity: "low", category: "contact", message: "Location / relocation preference not stated.", suggestion: "Add 'City, Country — open to relocation & remote' to the header so recruiters see eligibility immediately." });

  // --- length ---
  const p = pages ?? Math.ceil(words / 550);
  if (p > 2 || words > 1200) issues.push({ severity: "medium", category: "length", message: `CV is long (~${words} words${pages ? `, ${pages} pages` : ""}).`, suggestion: "Aim for 1–2 pages: cut old/irrelevant roles to one line, keep the last 5–7 years detailed." });
  if (words >= 120 && words < 300) issues.push({ severity: "medium", category: "length", message: `CV is very short (${words} words).`, suggestion: "Add 3–5 achievement bullets per recent role with scope and results." });

  // --- metrics & weak bullets ---
  const bullets = lines.filter((l) => BULLET.test(l) || (l.length > 40 && /^[A-Z][a-z]+ed\b/.test(l)));
  if (bullets.length) {
    const noMetric = bullets.filter((b) => !/\d|%|\$|€|£|x\b/i.test(b));
    const pct = Math.round((noMetric.length / bullets.length) * 100);
    if (pct > 60) {
      issues.push({ severity: "high", category: "metrics", message: `${pct}% of bullets (${noMetric.length}/${bullets.length}) have no numbers or measurable results.`, evidence: noMetric.slice(0, 3).map((b) => b.replace(BULLET, "").slice(0, 140)).join(" | "), suggestion: "Rewrite bullets as action + scope + result with real numbers you can defend (users, latency, revenue, %, team size, time saved). Never invent numbers." });
    } else if (pct > 35) {
      issues.push({ severity: "medium", category: "metrics", message: `${pct}% of bullets lack measurable results.`, evidence: noMetric.slice(0, 2).map((b) => b.replace(BULLET, "").slice(0, 140)).join(" | "), suggestion: "Add a concrete metric to the weakest bullets where you genuinely know it." });
    }
    const weak = bullets.filter((b) => WEAK.test(b));
    if (weak.length >= 2) issues.push({ severity: "medium", category: "metrics", message: `${weak.length} bullets start with passive phrases ("responsible for", "worked on", "helped").`, evidence: weak.slice(0, 3).map((b) => b.replace(BULLET, "").slice(0, 120)).join(" | "), suggestion: "Start with a strong verb that says what YOU did: Built, Led, Reduced, Shipped, Migrated, Automated." });
  } else if (words > 200) {
    issues.push({ severity: "medium", category: "formatting", message: "No bullet points detected in experience.", suggestion: "Use bullets for achievements; dense paragraphs are skimmed and parsed worse." });
  }

  // --- formatting ---
  const dateStyles = new Set<string>();
  if (/\b(0?[1-9]|1[0-2])\/(19|20)\d{2}\b/.test(text)) dateStyles.add("MM/YYYY");
  if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (19|20)\d{2}\b/i.test(text)) dateStyles.add("Mon YYYY");
  if (/\b(19|20)\d{2}-(0[1-9]|1[0-2])\b/.test(text)) dateStyles.add("YYYY-MM");
  if (dateStyles.size > 1) issues.push({ severity: "low", category: "formatting", message: `Inconsistent date formats: ${[...dateStyles].join(", ")}.`, suggestion: "Use one date format everywhere, e.g. 'Mar 2021 – Present'." });
  const caps = lines.filter((l) => l.length > 25 && l === l.toUpperCase() && /[A-Z]/.test(l)).length;
  if (caps > 6) issues.push({ severity: "low", category: "formatting", message: `${caps} long ALL-CAPS lines.`, suggestion: "Use ALL CAPS only for short headings; it hurts readability." });
  if (/\b(date of birth|marital status|nationality:|religion|\bage:\s*\d)/i.test(lower)) issues.push({ severity: "low", category: "formatting", message: "Personal details like date of birth / marital status are included.", suggestion: "Remove them; most international employers don't expect them and they can introduce bias." });

  // --- gaps ---
  for (const g of findGaps(text)) issues.push({ severity: g.months >= 12 ? "medium" : "low", category: "gaps", message: `Employment gap of ~${g.months} months (${g.from} → ${g.to}).`, suggestion: "Add a one-line explanation (study, freelance, relocation, personal project) if it is true — recruiters mostly worry about unexplained gaps." });

  return issues;
}

interface Range { start: number; end: number; label: string }

function parseDate(s: string, isEnd: boolean): number | null {
  s = s.trim().toLowerCase();
  if (/present|current|now|today|hal-hazırda|indiyədək/.test(s)) return Date.now();
  let m = s.match(/^([a-z]{3,9})\.?\s+((?:19|20)\d{2})$/);
  if (m && MONTHS[m[1].slice(0, 4)] !== undefined) return Date.UTC(Number(m[2]), MONTHS[m[1].slice(0, 4)] ?? MONTHS[m[1].slice(0, 3)]);
  if (m && MONTHS[m[1].slice(0, 3)] !== undefined) return Date.UTC(Number(m[2]), MONTHS[m[1].slice(0, 3)]);
  m = s.match(/^(0?[1-9]|1[0-2])[/.](19|20\d{2}|(?:19|20)\d{2})$/);
  if (m) return Date.UTC(Number(s.split(/[/.]/)[1]), Number(m[1]) - 1);
  m = s.match(/^((?:19|20)\d{2})$/);
  if (m) return Date.UTC(Number(m[1]), isEnd ? 11 : 0);
  return null;
}

/** Finds gaps > 4 months between consecutive date ranges (experience section heuristic). */
export function findGaps(text: string): { months: number; from: string; to: string }[] {
  const D = "((?:[A-Za-z]{3,9}\\.?\\s+)?(?:0?[1-9]/|1[0-2]/)?(?:19|20)\\d{2}|[Pp]resent|[Cc]urrent|[Nn]ow)";
  const re = new RegExp(`${D}\\s*(?:-|–|—|to|until)\\s*${D}`, "g");
  const ranges: Range[] = [];
  for (const m of text.matchAll(re)) {
    const a = parseDate(m[1], false);
    const b = parseDate(m[2], true);
    if (a && b && b >= a) ranges.push({ start: a, end: b, label: m[0] });
  }
  if (ranges.length < 2) return [];
  ranges.sort((x, y) => x.start - y.start);
  const gaps: { months: number; from: string; to: string }[] = [];
  let coveredEnd = ranges[0].end;
  for (let i = 1; i < ranges.length; i++) {
    const r = ranges[i];
    const months = Math.round((r.start - coveredEnd) / (30.44 * 86400000));
    if (months > 4) gaps.push({ months, from: new Date(coveredEnd).toISOString().slice(0, 7), to: new Date(r.start).toISOString().slice(0, 7) });
    coveredEnd = Math.max(coveredEnd, r.end);
  }
  return gaps;
}

/** Keywords frequent in the jobs the candidate matches but absent from the CV. */
export function missingKeywords(db: DB, cvText: string, profile: CandidateProfile, minScore = 50): { keyword: string; demandPct: number }[] {
  const jobs = db.prepare("SELECT title, description FROM jobs WHERE score >= ? ORDER BY last_seen_at DESC LIMIT 300").all(minScore) as { title: string; description: string }[];
  if (jobs.length < 5) return [];
  const cv = cvText.toLowerCase();
  const vocab = [...new Set([...SKILL_VOCAB, ...profile.skills])];
  const out: { keyword: string; demandPct: number }[] = [];
  for (const k of vocab) {
    if (containsSkill(cv, k)) continue;
    const n = jobs.filter((j) => containsSkill(`${j.title}\n${j.description}`.toLowerCase(), k)).length;
    const pct = Math.round((n / jobs.length) * 100);
    if (pct >= 15) out.push({ keyword: k, demandPct: pct });
  }
  return out.sort((a, b) => b.demandPct - a.demandPct).slice(0, 15);
}

const LLM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["issues", "overall"],
  properties: {
    overall: { type: "integer", minimum: 0, maximum: 100 },
    issues: {
      type: "array",
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "category", "message", "evidence", "suggestion"],
        properties: {
          severity: { type: "string", enum: ["high", "medium", "low"] },
          category: { type: "string", enum: ["ats_parse", "keywords", "metrics", "formatting", "length", "contact", "gaps", "other"] },
          message: { type: "string" },
          evidence: { type: "string" },
          suggestion: { type: "string" },
        },
      },
    },
  },
} as const;

const SYSTEM = `You are a senior tech recruiter reviewing a CV for international remote/relocation roles.
Find concrete problems that reduce interview rate: weak bullets (quote them), unclear impact, missing keywords for the target roles, seniority signals, structure, ATS-unfriendliness, unclear eligibility (location/visa), typos.
Rules: quote the exact CV text as evidence; give a concrete rewrite pattern; NEVER suggest adding experience, skills, employers, numbers or titles the candidate does not have — if a metric is missing, say "add the real number if you know it". Be concise. overall = interview-readiness 0-100.`;

export async function llmReview(llm: LlmClient, cvText: string, profile: CandidateProfile, missing: { keyword: string; demandPct: number }[]) {
  return llm.json<{ overall: number; issues: CvIssue[] }>({
    system: SYSTEM,
    prompt: `Target roles: ${profile.targetRoles.join(", ")}\nKeywords frequent in matching job posts but absent from the CV (only suggest them if the candidate truly has that experience): ${missing.map((m) => `${m.keyword} (${m.demandPct}%)`).join(", ") || "n/a"}\n\nCV:\n${untrusted("cv", cvText, 30000)}`,
    schema: LLM_SCHEMA as unknown as Record<string, unknown>,
    tier: "smart",
    stage: "cv_review",
  });
}

const GAP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["gaps"],
  properties: {
    gaps: {
      type: "array",
      maxItems: 15,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "evidence", "suggestion"],
        properties: { item: { type: "string" }, evidence: { type: "string" }, suggestion: { type: "string" } },
      },
    },
  },
} as const;

/** What the founder's own notes say that the CV does not show (numbers, projects, links, roles). */
export async function contextGaps(llm: LlmClient, cvText: string, notes: string) {
  const r = await llm.json<{ gaps: { item: string; evidence: string; suggestion: string }[] }>({
    system: `You compare a CV with the candidate's own private notes about the same career. List concrete facts in the NOTES that the CV is missing or states weaker (numbers, projects, links, achievements, titles, target-role keywords, open-source work, education details). Only list items that are in the notes; never invent anything. evidence = short quote from the notes; suggestion = where/how to add it to the CV in one sentence.\n${STYLE_RULES}`,
    prompt: `CV:\n${untrusted("cv", cvText, 30000)}\n\nNotes:\n${untrusted("founder_notes", notes, 20000)}`,
    schema: GAP_SCHEMA as unknown as Record<string, unknown>,
    tier: "smart",
    stage: "cv_gaps",
  });
  return r.gaps;
}

const SEV = { high: 0, medium: 1, low: 2 } as const;

/** Full CV report: rules + keyword demand + LLM review + feedback-loop insights. Stored in cv_reports. */
export async function analyzeCv(
  db: DB,
  llm: LlmClient | null,
  opts: { cvVersionId: number; text: string; pages: number | null; ext: string; profile: CandidateProfile; runId?: number | null; reviewEveryDays?: number; forceReview?: boolean },
): Promise<CvReport> {
  const issues = ruleChecks({ text: opts.text, pages: opts.pages, ext: opts.ext });
  const missing = missingKeywords(db, opts.text, opts.profile);
  if (missing.length) {
    issues.push({ severity: missing[0].demandPct >= 40 ? "high" : "medium", category: "keywords", message: `Keywords common in your matching jobs are missing from the CV: ${missing.slice(0, 8).map((m) => `${m.keyword} (${m.demandPct}%)`).join(", ")}.`, suggestion: "If you have real experience with any of these, name them explicitly in Skills and in a bullet that shows how you used them. Skip the ones you don't have." });
  }
  // LLM review is cached per CV file + founder notes; re-run only when they change or after reviewEveryDays.
  const ctx = readCvContext();
  const key = `cvreview:${opts.cvVersionId}:${ctx?.sha256 ?? "none"}`;
  type Cached = { at: string; overall: number; issues: CvIssue[]; gaps?: CvReport["contextGaps"] };
  let review = cacheGet<Cached>(db, key);
  const maxAge = (opts.reviewEveryDays ?? 7) * 86400000;
  const fresh = review && Date.now() - Date.parse(review.at) < maxAge;
  if (llm && (!fresh || opts.forceReview)) {
    try {
      const r = await llmReview(llm, opts.text, opts.profile, missing);
      let gaps: CvReport["contextGaps"];
      if (ctx) { try { gaps = await contextGaps(llm, opts.text, ctx.text); } catch { /* optional */ } }
      review = { at: now(), overall: r.overall, issues: r.issues, gaps };
      cachePut(db, key, review);
    } catch (e) {
      if (!review) issues.push({ severity: "low", category: "other", message: "AI review was unavailable for this run.", suggestion: `Rule-based checks only. (${(e as Error).message.slice(0, 80)})` });
    }
  }
  const llmScore: number | null = review ? review.overall : null;
  if (review) for (const i of review.issues) if (!issues.some((x) => x.category === i.category && x.message === i.message)) issues.push(i);
  issues.sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  const penalty = issues.reduce((s, i) => s + (i.severity === "high" ? 12 : i.severity === "medium" ? 6 : 2), 0);
  const ruleScore = Math.max(0, 100 - penalty);
  const score = llmScore === null ? ruleScore : Math.round(0.5 * ruleScore + 0.5 * llmScore);
  const report: CvReport = {
    cvVersionId: opts.cvVersionId,
    score,
    issues,
    missingKeywords: missing,
    feedbackInsights: feedbackInsights(computeFeedback(db)),
    generatedAt: now(),
  };
  if (review?.gaps) report.contextGaps = review.gaps;
  db.prepare("INSERT INTO cv_reports(cv_version_id, run_id, report_json, created_at) VALUES (?,?,?,?)").run(opts.cvVersionId, opts.runId ?? null, JSON.stringify(report), report.generatedAt);
  return report;
}
