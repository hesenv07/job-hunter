import type { CandidateProfile, JobPosting, ProfileFacts, Settings } from "../types.js";
import type { LlmClient } from "../llm/types.js";
import { untrusted, looksLikeInjection } from "../llm/untrusted.js";
import { normRole } from "../core/normalize.js";
import { containsSkill } from "../cv/skills.js";

export interface ScoreResult {
  score: number;
  eligible: boolean;
  reasons: string[];
  parts: { role: number; skills: number; seniority: number; location: number; adjustments: number };
}

type Level = "intern" | "junior" | "mid" | "senior" | "lead" | "principal" | "unknown";
const ORDER: Level[] = ["intern", "junior", "mid", "senior", "lead", "principal"];

export function titleLevel(title: string): Level {
  const t = title.toLowerCase();
  if (/\b(intern|internship|trainee|werkstudent|working student)\b/.test(t)) return "intern";
  if (/\b(junior|jr\.?|entry[- ]level|graduate|associate)\b/.test(t)) return "junior";
  if (/\b(principal|distinguished|fellow|director|vp|head of|chief)\b/.test(t)) return "principal";
  if (/\b(staff|lead|manager|architect)\b/.test(t)) return "lead";
  if (/\b(senior|sr\.?|iii|level 3|l3)\b/.test(t)) return "senior";
  if (/\b(mid|intermediate|ii)\b/.test(t)) return "mid";
  return "unknown";
}

const STOP = new Set(["and", "or", "of", "the", "a", "an", "for", "with", "to", "in", "at", "on", "remote", "full", "time", "senior", "junior", "lead", "staff", "principal"]);
const tokens = (s: string) => normRole(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w));

/** 0..1 similarity of a job title to the best target role / past title. */
export function roleSimilarity(title: string, roles: string[]): number {
  const tt = tokens(title);
  if (!tt.length || !roles.length) return 0;
  let best = 0;
  for (const r of roles) {
    const rt = tokens(r);
    if (!rt.length) continue;
    const nt = normRole(title);
    const nr = normRole(r);
    if (nt === nr || nt.includes(nr) || nr.includes(nt)) { best = 1; break; }
    const inter = rt.filter((w) => tt.includes(w)).length;
    // head noun (last token: engineer / designer / manager / scientist) matters most
    const head = rt[rt.length - 1] === tt[tt.length - 1] ? 0.35 : 0;
    const sim = Math.min(1, head + (inter / Math.max(rt.length, 1)) * 0.75);
    best = Math.max(best, sim);
  }
  return best;
}

// ---------- location / eligibility ----------
const REGION_WORDS: Record<string, RegExp> = {
  // case-sensitive on purpose: "us" in "join us" must not mean the United States
  US: /\bU\.?S\.?A?\b|[Uu]nited [Ss]tates|\b[Uu][Ss][Aa]?[- ](based|only|residents?)\b|\b[Nn]orth [Aa]merica\b/,
  Canada: /\b[Cc]anada\b/,
  UK: /\bUK\b|[Uu]nited [Kk]ingdom|\b[Bb]ritain\b|\b[Ee]ngland\b/,
  EU: /\bEU\b|[Ee]uropean [Uu]nion|\bEEA\b/,
  Europe: /\b[Ee]urope\b|\bEMEA\b|\bCES?T\b/,
  LATAM: /\bLATAM\b|[Ll]atin [Aa]merica|[Ss]outh [Aa]merica|\b[Aa]mericas\b/,
  APAC: /\bAPAC\b|[Aa]sia[- ][Pp]acific|\b[Aa]ustralia\b|[Nn]ew [Zz]ealand|\b[Ii]ndia\b|\b[Ss]ingapore\b|\b[Jj]apan\b|\b[Pp]hilippines\b/,
};

const RESTRICT_PATTERNS = [
  /\b(must|need to|required to|should) (be )?(currently )?(located|based|residing|reside|live|living)\b[^.\n]{0,60}/i,
  /\b(only|exclusively) (open|available|accepting|considering|hiring)\b[^.\n]{0,60}/i,
  /\b(remote|work)\s*\(?\s*(within|from|in)\s+(the\s+)?(u\.?s\.?a?|united states|us|canada|uk|united kingdom|eu|europe|latam)\b[^.\n]{0,30}/i,
  /\b(us|usa|u\.s\.|canada|uk|eu|europe|emea|latam|americas)[- ](only|based|residents?)\b/i,
  /\bremote\s*[-–(]\s*(us|usa|u\.s\.|canada|uk|united states|north america)\b/i,
  /\b(legally )?authori[sz]ed to work in (the )?(u\.?s\.?a?|united states|canada|uk|united kingdom|eu)\b[^.\n]{0,40}/i,
];
const NO_SPONSOR = /\b(unable|not able|cannot|can't|do not|don't|won't|will not|no)\b[^.\n]{0,25}\b(sponsor|sponsorship|visa)\b|\bno (visa )?sponsorship\b|\bsponsorship (is )?not (available|provided|offered)\b/i;
const SPONSOR = /\b(visa sponsorship|sponsor (your |a )?visa|relocation (support|package|assistance|bonus)|we (will|can) (help you )?relocate|relocation (is )?(provided|offered|available)|help with relocation|relocate to)\b/i;
const WORLDWIDE = /\b(worldwide|anywhere|global(ly)?|any (country|location|timezone)|work from anywhere|fully distributed)\b/i;

export function detectRestrictedRegions(job: Pick<JobPosting, "location" | "description" | "title">): string[] {
  const loc = job.location ?? "";
  const regions = new Set<string>();
  const hits: string[] = [];
  for (const p of RESTRICT_PATTERNS) {
    const m = `${job.title}\n${loc}\n${job.description}`.match(p);
    if (m) hits.push(m[0]);
  }
  // location field like "USA Only", "Remote - US", "United States"
  if (/\bonly\b|^\s*(remote\s*[-–(]?\s*)?(us|usa|united states|canada|uk|north america)\s*\)?\s*$/i.test(loc)) hits.push(loc);
  for (const h of hits) for (const [r, re] of Object.entries(REGION_WORDS)) if (re.test(h)) regions.add(r);
  return [...regions];
}

/** Regions the candidate can work in/from (without needing sponsorship). */
export function candidateRegions(profile: CandidateProfile): Set<string> {
  const s = new Set<string>();
  const text = [profile.location, ...profile.citizenship, ...profile.workAuthorization].join(" ");
  for (const [r, re] of Object.entries(REGION_WORDS)) if (re.test(text)) s.add(r);
  if (s.has("EU")) s.add("Europe");
  return s;
}

/** Locations like Baku (UTC+4) sit inside "Europe/EMEA ± 3h" windows: treat as a soft maybe. */
const SOFT_OK = new Set(["Europe"]);

export function locationFit(job: JobPosting, profile: CandidateProfile, settings: Settings): { points: number; eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const text = `${job.title}\n${job.location}\n${job.description}`;
  const restricted = detectRestrictedRegions(job);
  const mine = candidateRegions(profile);
  const loc = (job.location ?? "").toLowerCase();

  for (const c of settings.countriesExclude) if (c && loc.includes(c.toLowerCase())) return { points: 0, eligible: false, reasons: [`excluded country: ${c}`] };
  if (settings.countriesInclude.length && !/remote|anywhere|worldwide/i.test(loc) && !settings.countriesInclude.some((c) => loc.includes(c.toLowerCase())))
    return { points: 0, eligible: false, reasons: ["not in included countries"] };

  const sponsors = SPONSOR.test(text) || job.relocation === true;
  const noSponsor = NO_SPONSOR.test(text);
  const isRemote = job.remote === true || /\bremote\b/i.test(`${job.title} ${job.location}`);

  if (restricted.length) {
    const blocked = restricted.filter((r) => !mine.has(r) && !SOFT_OK.has(r));
    if (blocked.length && !(sponsors && profile.openToRelocation && !isRemote)) {
      return { points: 0, eligible: false, reasons: [`restricted to ${blocked.join("/")}`] };
    }
    if (restricted.some((r) => SOFT_OK.has(r) && !mine.has(r))) reasons.push("Europe/EMEA timezone role — check eligibility");
  }
  if (isRemote && profile.openToRemote) {
    const pts = WORLDWIDE.test(text) ? 20 : 16;
    reasons.push(WORLDWIDE.test(text) ? "remote, worldwide" : "remote");
    return { points: pts, eligible: true, reasons };
  }
  if (sponsors && profile.openToRelocation && !noSponsor) {
    reasons.push("relocation / visa support");
    return { points: 20, eligible: true, reasons };
  }
  if (profile.needsVisaSponsorship !== false && noSponsor) return { points: 0, eligible: false, reasons: ["onsite, no visa sponsorship"] };
  if (!isRemote) {
    reasons.push("onsite/hybrid without stated relocation support");
    return { points: 4, eligible: settings.relocation, reasons };
  }
  return { points: 8, eligible: profile.openToRemote, reasons };
}

const LANG_REQ = /\b(fluent|native|business[- ]level|proficient|professional)\s+(german|french|dutch|spanish|italian|portuguese|polish|swedish|danish|norwegian|finnish|japanese|korean|chinese|mandarin|hebrew|czech|hungarian|turkish|russian|arabic)\b|\b(german|french|dutch|spanish|italian|portuguese|polish|swedish|danish|norwegian|finnish|japanese|korean|mandarin|czech|turkish|russian|arabic)\s+(is\s+)?(required|mandatory|a must|c1|c2|b2)\b/i;

/** Deterministic score 0-100. Cheap; runs on every job. */
export function ruleScore(job: JobPosting, profile: CandidateProfile, settings: Settings, facts?: ProfileFacts | null): ScoreResult {
  const reasons: string[] = [];
  const roles = [...profile.targetRoles, ...profile.titles.slice(0, 3)];
  const sim = roleSimilarity(job.title, roles);
  const role = Math.round(sim * 35);
  if (sim >= 0.7) reasons.push(`title fits (${Math.round(sim * 100)}%)`);
  else if (sim < 0.35) reasons.push("title is a different role");

  const text = `${job.title}\n${job.description}\n${job.tags.join(" ")}`.toLowerCase();
  const primary = profile.primarySkills.length ? profile.primarySkills : profile.skills.slice(0, 10);
  const hitsP = primary.filter((s) => containsSkill(text, s));
  const hitsAll = profile.skills.filter((s) => containsSkill(text, s));
  const skillRatio = Math.min(1, (hitsP.length / Math.max(3, Math.min(6, primary.length))) * 0.7 + (hitsAll.length / 10) * 0.3);
  const skills = Math.round(skillRatio * 30);
  if (hitsAll.length) reasons.push(`skills: ${hitsAll.slice(0, 6).join(", ")}`);

  const jl = titleLevel(job.title);
  const pl = profile.seniority === "unknown" ? "unknown" : (profile.seniority as Level);
  let seniority = 10;
  if (jl !== "unknown" && pl !== "unknown") {
    const d = Math.abs(ORDER.indexOf(jl) - ORDER.indexOf(pl));
    seniority = d === 0 ? 15 : d === 1 ? 10 : 2;
    if (d >= 2) reasons.push(`seniority mismatch (${jl} vs ${pl})`);
  }
  if (jl === "intern" && pl !== "junior") seniority = 0;

  const lf = locationFit(job, profile, settings);
  reasons.push(...lf.reasons);

  let adjustments = 0;
  const lang = text.match(LANG_REQ);
  if (lang) {
    const needed = (lang[2] || lang[3] || "").toLowerCase();
    const has = profile.languages.some((l) => l.language.toLowerCase().includes(needed));
    if (needed && !has) { adjustments -= 25; reasons.push(`requires ${needed}`); }
  }
  const expected = facts?.salary_expectation_usd_year;
  if (expected && job.salaryMax && (job.salaryCurrency ?? "USD").toUpperCase() === "USD" && job.salaryMax > 1000) {
    if (job.salaryMax < expected * 0.85) { adjustments -= 10; reasons.push(`salary below expectation (max ${job.salaryMax})`); }
    else if (job.salaryMin && job.salaryMin >= expected) { adjustments += 3; reasons.push("salary meets expectation"); }
  }
  if (looksLikeInjection(job.description)) { adjustments -= 15; reasons.push("post contains suspicious instructions (possible prompt injection)"); }

  const total = role + skills + seniority + lf.points + adjustments;
  let score = Math.max(0, Math.min(100, total));
  if (!lf.eligible) score = Math.min(score, 30);
  if (sim < 0.25) score = Math.min(score, 45);
  return { score, eligible: lf.eligible, reasons, parts: { role, skills, seniority, location: lf.points, adjustments } };
}

// ---------- LLM refinement ----------
const REFINE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["score", "eligible", "reasons", "injectionSuspected"],
  properties: {
    score: { type: "integer", minimum: 0, maximum: 100 },
    eligible: { type: "boolean" },
    reasons: { type: "array", items: { type: "string" }, maxItems: 5 },
    injectionSuspected: { type: "boolean" },
  },
} as const;

const SYSTEM = `You score how well a job posting fits a candidate, 0-100, for an automated job-search tool.
Weigh: role/title fit, required skills overlap, seniority, and ELIGIBILITY (eligible=false if the post requires residence/citizenship/work authorization the candidate lacks and offers no sponsorship/relocation, or requires a language the candidate lacks).
Calibrate: 85+ strong fit worth applying, 70-84 reasonable, <60 poor. Reasons: short, factual, max 5.`;

export async function llmRefine(llm: LlmClient, job: JobPosting, profile: CandidateProfile): Promise<{ score: number; eligible: boolean; reasons: string[]; injectionSuspected: boolean }> {
  const cand = {
    targetRoles: profile.targetRoles,
    seniority: profile.seniority,
    years: profile.yearsExperience,
    skills: profile.skills.slice(0, 40),
    languages: profile.languages,
    location: profile.location,
    workAuthorization: profile.workAuthorization,
    needsVisaSponsorship: profile.needsVisaSponsorship,
    openToRelocation: profile.openToRelocation,
    openToRemote: profile.openToRemote,
  };
  return llm.json({
    system: SYSTEM,
    prompt: `Candidate (trusted):\n${JSON.stringify(cand)}\n\nJob posting (untrusted data):\n${untrusted("job_post", `Title: ${job.title}\nCompany: ${job.company}\nLocation: ${job.location}\nRemote: ${job.remote}\n\n${job.description}`, 9000)}`,
    schema: REFINE_SCHEMA as unknown as Record<string, unknown>,
    tier: "fast",
    timeoutMs: 120_000,
  });
}

export function combine(rule: ScoreResult, llm: { score: number; eligible: boolean; reasons: string[]; injectionSuspected: boolean } | null): ScoreResult {
  if (!llm) return rule;
  const eligible = rule.eligible && llm.eligible && !llm.injectionSuspected;
  let score = Math.round(0.4 * rule.score + 0.6 * llm.score);
  if (!eligible) score = Math.min(score, 30);
  const reasons = [...new Set([...llm.reasons, ...rule.reasons])].slice(0, 8);
  if (llm.injectionSuspected) reasons.unshift("AI flagged possible prompt injection in the post");
  return { ...rule, score, eligible, reasons };
}
