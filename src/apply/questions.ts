import { createHash } from "node:crypto";
import type { EducationFact, LanguageFact, ProfileFacts } from "../types.js";
import { stripTodos } from "../config/facts.js";
import { convert, noDashes, onsiteEstimate } from "./marketSalary.js";
import type { LlmClient } from "../llm/types.js";
import { DATA_RULES, untrusted } from "../llm/untrusted.js";
import { log } from "../core/log.js";

/**
 * Screening-question answering. HARD RULE: every answer value originates from ProfileFacts
 * (or the pre-written cover letter for free-text "why us" fields). The LLM may only point at
 * an existing fact key; it can never supply answer text.
 */

export type QuestionKind =
  | "text" | "textarea" | "number" | "date" | "select" | "radio" | "buttons"
  | "combobox" | "checkbox" | "checkboxgroup" | "file";

export interface Question {
  label: string;
  kind: QuestionKind;
  required: boolean;
  options?: string[];
  /** <input type> for text-like kinds. */
  inputType?: string;
  /** Extra identifying text (name / id / placeholder), used only when the label does not match. */
  hints?: string[];
  maxLength?: number;
}

export type Answer =
  | { kind: "text"; value: string }
  | { kind: "option"; option: string }
  | { kind: "options"; options: string[] }
  | { kind: "check"; checked: boolean };

export interface AnswerContext {
  facts: ProfileFacts;
  coverLetter: string;
  llm?: LlmClient;
  /** The company being applied to (for "have you worked at <Company> before"). */
  company?: string;
  /** The job being applied to (salary strategy, how-did-you-hear). */
  job?: AnswerJob;
  /** Persistent cache for LLM question->fact-key mappings (same question text is never mapped twice). */
  mapCache?: MapCache;
}

export interface MapCache { get(key: string): unknown; put(key: string, value: unknown): void }

export interface AnswerJob {
  title?: string; location?: string; remote?: boolean | null;
  salaryMin?: number | null; salaryMax?: number | null; salaryCurrency?: string | null; source?: string;
}

export interface Resolved { answer: Answer | null; source: "answers" | "rule" | "llm" | "none"; factKey?: string }

interface Fact { key: string; text?: string; bool?: boolean; list?: string[]; num?: number }

export function norm(s: string): string {
  return s.toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** Turn an element name/id like "job_application[first_name]" or "_systemfield_name" into words. */
export function hintWords(s: string): string {
  return norm(s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/systemfield|job application|urls|cards|field\d*/gi, " "));
}

const PLACEHOLDER_OPT = /^(select|choose|please|pick|-+|none|—|…|\.\.\.)\b|^$/i;
export const isPlaceholderOption = (o: string) => PLACEHOLDER_OPT.test(o.trim());

// ---------------------------------------------------------------- regions / authorization
const EU_MEMBERS = ["austria","belgium","bulgaria","croatia","cyprus","czech republic","czechia","denmark","estonia","finland","france","germany","greece","hungary","ireland","italy","latvia","lithuania","luxembourg","malta","netherlands","poland","portugal","romania","slovakia","slovenia","spain","sweden"];
const OTHER_COUNTRIES = ["canada","australia","new zealand","switzerland","norway","india","brazil","mexico","singapore","japan","israel","turkey","united arab emirates","uae","south africa","azerbaijan","georgia","ukraine","serbia"];

export function detectRegion(n: string): string | null {
  if (/\bunited states\b|\busa\b|\bu s a?\b|\bthe us\b|\bus (work|employment|based|citizen|permanent|authorization)|\bin us\b/.test(n)) return "us";
  if (/\bunited kingdom\b|\buk\b|\bgreat britain\b|\bbritain\b|\bengland\b/.test(n)) return "uk";
  if (/\beuropean union\b|\beu\b|\beea\b|\bschengen\b/.test(n)) return "eu";
  for (const c of [...EU_MEMBERS, ...OTHER_COUNTRIES]) if (new RegExp(`\\b${c}\\b`).test(n)) return c;
  if (/\beurope\b/.test(n)) return "eu";
  return null;
}

const ALIASES: Record<string, string[]> = {
  ca: ["ca", "canada"],
  canada: ["ca", "canada"],
  us: ["us", "usa", "u s", "united states", "america"],
  uk: ["uk", "united kingdom", "great britain", "britain", "gb"],
  eu: ["eu", "european union", "europe", "eea"],
  czechia: ["czechia", "czech republic"],
  "czech republic": ["czechia", "czech republic"],
  uae: ["uae", "united arab emirates"],
};

function lookupAuth(facts: ProfileFacts, region: string): { key: string; value: string } | null {
  const wa = facts.work_authorization;
  if (!wa) return null;
  const entries = Object.entries(wa).map(([k, v]) => [norm(k), k, v] as const);
  const names = ALIASES[region] ?? [region];
  for (const [nk, k, v] of entries) if (names.includes(nk)) return { key: k, value: v };
  if (EU_MEMBERS.includes(region)) {
    for (const [nk, k, v] of entries) if (ALIASES.eu.includes(nk)) return { key: k, value: v };
  }
  for (const [nk, k, v] of entries) if (nk === "other") return { key: k, value: v };
  return null;
}

/** true = authorized without sponsorship; false = needs sponsorship / not authorized; null = unknown. */
export function parseAuthorized(value: string): boolean | null {
  const v = norm(value);
  if (/\bno sponsorship\b|\bwithout sponsorship\b|\bsponsorship (is )?not (needed|required)\b|\bno visa (needed|required)\b|\bnot require\b/.test(v)) return true;
  if (/\b(need|needs|require|requires|sponsorship|sponsor|visa required|not authorized|not authorised|unauthorized|unauthorised|no work|cannot|not eligible|not allowed|no)\b/.test(v)) return false;
  if (/\b(citizen|citizenship|authorized|authorised|permanent|resident|eligible|work permit|blue card|settled|yes|right to work|national|passport|ok|allowed|can work)\b/.test(v)) return true;
  return null;
}

// ---------------------------------------------------------------- option choice
const YES = /^(yes|y|true|i do|i am|i will|i have|i can|i would|i consent|i agree|agree|accept|confirm)\b/;
const NO = /^(no|n|false|i do not|i dont|i am not|i will not|i wont|i have not|i cannot|i cant|i would not|not|decline to answer)\b/;
const DECLINE = /\b(decline|prefer not|dont wish|do not wish|not wish|choose not|rather not|(do|does) not (want|wish) to|not want to (answer|say|disclose|identify)|not to (say|disclose|answer|identify|specify)|not disclose|no answer|undisclosed)\b/;

/** Pick the option matching a boolean or text fact. Returns the ORIGINAL option label. */
export function chooseOption(options: string[], want: { bool?: boolean; text?: string; list?: string[] }): string | null {
  const opts = options.filter((o) => !isPlaceholderOption(o));
  if (want.bool !== undefined) {
    const hit = opts.find((o) => (want.bool ? YES : NO).test(norm(o)) && !(want.bool ? NO : YES).test(norm(o)));
    if (hit) return hit;
    // "I am authorized ..." vs "I am not authorized ..." handled by YES/NO above; no safe fallback.
    return null;
  }
  const candidates = [want.text, ...(want.list ?? [])].filter((x): x is string => !!x).map(norm).filter(Boolean);
  for (const c of candidates) {
    const exact = opts.find((o) => norm(o) === c);
    if (exact) return exact;
  }
  for (const c of candidates) {
    const part = opts.find((o) => { const no = norm(o); return no.length > 1 && (no.includes(c) || c.includes(no)); });
    if (part) return part;
  }
  return null;
}

const CHOICE_KINDS = new Set<QuestionKind>(["select", "radio", "buttons", "combobox"]);

// ---------------------------------------------------------------- fact -> answer
function toFactFromString(key: string, s: string): Fact {
  const n = norm(s);
  if (n === "yes" || n === "true") return { key, bool: true, text: s };
  if (n === "no" || n === "false") return { key, bool: false, text: s };
  return { key, text: s };
}

function build(q: Question, f: Fact): Answer | null {
  const opts = q.options ?? [];
  switch (q.kind) {
    case "file":
      return null;
    case "checkbox": {
      if (f.bool !== undefined) return { kind: "check", checked: f.bool };
      return null;
    }
    case "checkboxgroup": {
      const wanted = [f.text, ...(f.list ?? [])].filter((x): x is string => !!x);
      const picked = wanted.map((w) => chooseOption(opts, { text: w })).filter((x): x is string => !!x);
      const uniq = [...new Set(picked)];
      return uniq.length ? { kind: "options", options: uniq } : null;
    }
    case "select": case "radio": case "buttons": case "combobox": {
      // Async search comboboxes (e.g. "Location (City)") show no options until you type: type the fact text.
      if (q.kind === "combobox" && !opts.length && f.bool === undefined && (f.text ?? "").trim()) return { kind: "option", option: f.text!.trim() };
      const o = f.bool !== undefined
        ? chooseOption(opts, { bool: f.bool })
        : chooseOption(opts, { text: f.text ?? (f.num !== undefined ? String(f.num) : undefined), list: f.list });
      return o ? { kind: "option", option: o } : null;
    }
    default: {
      // text-like
      let v: string | undefined;
      if (q.inputType === "number") {
        const num = f.num ?? (f.text !== undefined && /^-?[\d.,]+$/.test(f.text.trim()) ? Number(f.text.replace(/,/g, "")) : undefined);
        if (num === undefined || Number.isNaN(num)) return null;
        v = String(num);
      } else if (q.kind === "date") {
        if (!f.text || !/^\d{4}-\d{2}-\d{2}$/.test(f.text.trim())) return null;
        v = f.text.trim();
      } else if (f.text !== undefined) v = f.text;
      else if (f.list) v = f.list.join(", ");
      else if (f.num !== undefined) v = String(f.num);
      else if (f.bool !== undefined) v = f.bool ? "Yes" : "No";
      if (v === undefined || v === "") return null;
      if (q.maxLength && q.maxLength > 0 && v.length > q.maxLength) return null;
      return { kind: "text", value: v };
    }
  }
}

// ---------------------------------------------------------------- rules
const MARKETING = /market|newsletter|subscribe|promotion|special offers?|\bsms\b|text messages?|whatsapp|\bevents?\b|webinar|talent (community|network|pool)|future (opportunit|role|position|job|opening)|other (opportunit|role|position|job|opening)|keep me (updated|informed|posted)|stay (in touch|connected|updated)|contact me (about|regarding|for) (other|future)|third part(y|ies)|\bpartners?\b|\bpaid\b|\bfees?\b|purchase|payment|premium|pay for|upgrade|credit card|keep (my|your) (application|resume|cv|details|information) on file/;
// Only privacy / data-processing-for-this-application boxes may be auto-ticked.
const DATA_CONSENT = /privacy|data (processing|protection|privacy)|personal (data|information)|gdpr|process(ing)? (of )?my (personal )?(data|information)|recruitment (process|purposes)/;
// Anything else that smells like a commitment is left to the founder (unless facts.answers says so).
const RISKY_COMMIT = /\bterms\b|arbitrat|certif|background|non[- ]?compete|\bcosts?\b|\bfees?\b|\bagree(s|ment)?\b|acknowledge|\bunderstand|truthful|accurate/;
// Never automated, whatever the policy: money, restrictive covenants, NDAs, indemnities, accounts/passwords.
const LEGAL_HARD = /non[- ]?compete|non[- ]?disclosure|\bnda\b|non[- ]?solicit|indemnif|liabilit|\bfee\b|\bfees\b|payment|pay (a|the|for)|purchase|subscription|contract(ual)? terms|employment agreement|create (an? )?(account|password)|\bpassword\b/;
// Founder-approvable via consent_policy (default: founder decides).
const ARBITRATION = /arbitrat|\bwaive|waiver|class action|jury|binding agreement/;
const TERMS_ACK = /terms of (service|use)|terms and conditions|\bthe terms\b|\bterms\b/;
const COVER_RE = /^why\b|(made|makes) you (want|curious|interested|apply)|want to (work|join) (at|with|us)|cover letter|why (do you|would you|are you|us\b|this|our|work|join)|motivation|motivated|additional information|anything else|tell us (more )?about (yourself|you)|introduce yourself|message (to|for) (the )?(hiring|team|recruiter)|what (interests|excites|attracts) you|a bit about yourself|\babout you\b|\bnotes?\b|comments?\b|why.*(interested|apply)/;
const EEO_RE = /\b(gender|sex)\b|\brace\b|ethnic|hispanic|latino|veteran|military|disabilit|sexual orientation|transgender|lgbt|protected (class|veteran)|demographic|self identif|\bsexuality\b/;
const AUTH_PHRASE = /authori[sz]ed|authori[sz]ation|eligible to work|legally (able|entitled|permitted|allowed|work)|right to work|work permit|permission to work|allowed to work|legal right/;
const RESIDENCE_PHRASE = /country (you|where you|in which you) (currently )?(reside|live|are based|are located)|(current )?country of residence|where you (currently )?(live|reside)/;
const ROLE_COUNTRY_PHRASE = /country (where|in which) (this|the) (role|position|job) is (located|based)|country of (this|the) (role|position|job)|in the country (for which|where) you are applying|country (where|in which) you are applying|country you are applying (to|for|in)|location of (this|the) (role|position)/;
const WITHOUT_SPONSOR = /without (the need for |requiring |needing |any )?(visa )?sponsor|no (visa )?sponsorship (needed|required)/;

type Extra = { company?: string; job?: AnswerJob };
type Rule = {
  name: string;
  test: (n: string, q: Question, f: ProfileFacts) => boolean;
  resolve: (f: ProfileFacts, n: string, q: Question, x: Extra) => Fact | null;
};

const str = (key: string, v: string | undefined | null): Fact | null => (v ? { key, text: v } : null);
const yn = (key: string, v: boolean | undefined): Fact | null => (v === undefined ? null : { key, bool: v });
const hasWord = (hay: string, needle: string) => !!needle && new RegExp(`(^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(hay);
const numFact = (key: string, v: number | string | undefined): Fact | null => {
  if (v === undefined || v === "") return null;
  if (typeof v === "number") return { key, num: v, text: String(v) };
  const cleaned = v.replace(/[,\s]/g, "");
  return /^\d+(\.\d+)?$/.test(cleaned) ? { key, num: Number(cleaned), text: cleaned } : { key, text: v };
};

// ---- languages / education / skills helpers
const langName = (l: string | LanguageFact) => (typeof l === "string" ? l : l.language);
const langLevel = (l: string | LanguageFact) => (typeof l === "string" ? undefined : l.level);
const langNames = (f: ProfileFacts) => (f.languages ?? []).map(langName);
const LOW_LEVEL = /\b(basic|beginner|elementary|a1|a2|none|limited)\b/;

const SKILL_ALIAS: Record<string, string> = {
  reactjs: "react", nodejs: "node", ts: "typescript", golang: "go", postgres: "postgresql", k8s: "kubernetes",
  js: "javascript", py: "python", vuejs: "vue", nextjs: "next", expressjs: "express", nestjs: "nest",
};
export function canonSkill(s: string): string {
  let n = norm(s);
  if (n.endsWith(" js")) n = n.slice(0, -3);
  return SKILL_ALIAS[n] ?? SKILL_ALIAS[n.replace(/ /g, "")] ?? n;
}
function skillVariants(canon: string): string[] {
  const v = new Set([canon, `${canon} js`, `${canon}js`]);
  for (const [a, c] of Object.entries(SKILL_ALIAS)) if (c === canon) v.add(a);
  return [...v];
}
/** Years for the skill named in the label: number, null (a skill is asked but unknown), or undefined (not a skill question). */
function skillYears(f: ProfileFacts, n: string): number | null | undefined {
  if (!/\b(years?|yrs?)\b/.test(n)) return undefined;
  let best: { len: number; v: number } | null = null;
  for (const [k, v] of Object.entries(f.skill_years ?? {})) {
    if (typeof v !== "number") continue;
    for (const variant of skillVariants(canonSkill(k))) {
      if (hasWord(n, variant) && (!best || variant.length > best.len)) best = { len: variant.length, v };
    }
  }
  if (best) return best.v;
  const marker = /\b(?:experience|years|yrs)(?: do you have| have you had| have you)? (?:with|using|working with|building with) (?!total\b|your\b|the\b|us\b)\S/.test(n)
    || /how many years (?:have you )?(?:worked|been working|used|worked with) (?!in total)\S/.test(n);
  return marker ? null : undefined;
}

const eduItem = (e: string | EducationFact): EducationFact => (typeof e === "string" ? { degree: e } : e);
function degreeVariants(d: string): string[] {
  const n = norm(d);
  if (/bachelor|\bbsc\b|\bb ?s\b|\bb ?a\b|undergraduate/.test(n)) return ["bachelor", "bachelors", "bsc", "undergraduate"];
  if (/master|\bmsc\b|\bm ?s\b|\bm ?a\b|\bmba\b/.test(n)) return ["master", "masters", "msc", "graduate"];
  if (/phd|doctor/.test(n)) return ["phd", "doctorate", "doctoral"];
  return [];
}

// ---- region matching for relocation / citizenship
function regionCovers(regionStr: string, target: string): boolean | null {
  const rn = norm(regionStr);
  if (hasWord(target, rn)) return true;
  const tr = detectRegion(target);
  const rr = detectRegion(rn) ?? rn;
  if (tr === null) return null; // unrecognised place: cannot tell
  if (tr === rr) return true;
  if (rr === "eu" && EU_MEMBERS.includes(tr)) return true;
  return false;
}
function citizenOf(f: ProfileFacts, region: string): boolean | null {
  if (!f.citizenship?.length) return null;
  const names = ALIASES[region] ?? [region];
  return f.citizenship.some((c) => { const nc = norm(c); return names.includes(nc) || (region === "eu" && EU_MEMBERS.includes(nc)); });
}

// ---- travel option pick, e.g. "0-25%", "Up to 10%", "None"
function pickPercentOption(opts: string[], pct: number): string | null {
  for (const o of opts) {
    const no = norm(o);
    const nums = (o.match(/\d+/g) ?? []).map(Number);
    if (!nums.length) { if (pct === 0 && /\b(none|no travel|never)\b/.test(no)) return o; continue; }
    if (/up to|less than|under|max|no more than|<|at most/.test(o.toLowerCase())) { if (pct <= nums[0]) return o; continue; }
    if (nums.length >= 2) { if (pct >= nums[0] && pct <= nums[1]) return o; continue; }
    if (pct === nums[0]) return o;
  }
  return null;
}

function salaryFact(f: ProfileFacts, n: string, q: Question): Fact | null {
  const raw = q.label.toLowerCase();
  const se = f.salary_expectations ?? {};
  const eur = /\beur\b|euro|€/.test(raw), gbp = /\bgbp\b|pound|£|sterling/.test(raw), usd = /\busd\b|dollar|\$/.test(raw);
  const monthly = /\bmonth(ly)?\b|per month|\/ ?mo\b/.test(raw);
  const remote = /\bremote\b/.test(n);
  if (eur) return monthly ? null : numFact("salary_expectations.eu_annual_eur", se.eu_annual_eur);
  if (gbp) return monthly ? null : numFact("salary_expectations.uk_annual_gbp", se.uk_annual_gbp);
  if (usd) {
    if (monthly) return numFact("salary_expectations.remote_monthly_usd", se.remote_monthly_usd);
    return numFact("salary_expectations.us_annual_usd", se.us_annual_usd ?? f.salary_expectation_usd_year);
  }
  if (monthly && remote) return numFact("salary_expectations.remote_monthly_usd", se.remote_monthly_usd);
  const region = detectRegion(n);
  if (region === "uk" && se.uk_annual_gbp !== undefined) return numFact("salary_expectations.uk_annual_gbp", se.uk_annual_gbp);
  if (region === "us" && (se.us_annual_usd ?? f.salary_expectation_usd_year) !== undefined) return numFact("salary_expectations.us_annual_usd", se.us_annual_usd ?? f.salary_expectation_usd_year);
  if (region === "eu" && se.eu_annual_eur !== undefined) return numFact("salary_expectations.eu_annual_eur", se.eu_annual_eur);
  if (q.inputType === "number") {
    const v = f.salary_expectation_usd_year ?? se.us_annual_usd;
    return v === undefined ? null : numFact("salary_expectation_usd_year", v);
  }
  if (f.salary_expectation) return { key: "salary_expectation", text: f.salary_expectation };
  if (se.other) return { key: "salary_expectations.other", text: se.other };
  if (f.salary_expectation_usd_year !== undefined) return numFact("salary_expectation_usd_year", f.salary_expectation_usd_year);
  return null;
}

/** Salary strategy (remote text/monthly/annual; onsite = posted max or market x multiplier). undefined = strategy not applicable. */
function strategyFact(f: ProfileFacts, n: string, q: Question, job: AnswerJob | undefined): Fact | null | undefined {
  const st = f.salary_strategy;
  const remote = job?.remote === true || /\bremote\b/.test(n);
  if (!st || !(job || remote)) return undefined;
  const raw = q.label.toLowerCase();
  const cur = /\beur\b|euro|€/.test(raw) ? "EUR" : /\bgbp\b|pound|£|sterling/.test(raw) ? "GBP" : /\busd\b|dollar|\$/.test(raw) ? "USD" : null;
  const monthly = /\bmonth(ly)?\b|per month|\/ ?mo\b/.test(raw);
  const numeric = q.inputType === "number";
  const key = "salary_strategy";
  const out = (v: number, currency: string): Fact => {
    const amount = Math.round(v);
    return numeric ? { key, num: amount, text: String(amount) } : { key, text: `${amount.toLocaleString("en-US")} ${currency} per ${monthly ? "month" : "year"}` };
  };
  if (remote) {
    if (!numeric && (!cur || cur === "USD") && st.remote_text) return { key, text: noDashes(st.remote_text) };
    const usd = monthly ? (st.remote_monthly_usd ?? (st.remote_annual_usd !== undefined ? st.remote_annual_usd / 12 : undefined))
      : (st.remote_annual_usd ?? (st.remote_monthly_usd !== undefined ? st.remote_monthly_usd * 12 : undefined));
    if (usd === undefined) return st.remote_text && !numeric ? { key, text: noDashes(st.remote_text) } : null;
    const target = cur ?? "USD";
    const v = target === "USD" ? usd : convert(usd, "USD", target);
    return v === null ? null : out(v, target);
  }
  // onsite / relocation
  const est = onsiteEstimate(job, { multiplier: st.onsite_multiplier, floorUsdYear: st.onsite_floor_usd_year });
  const target = cur ?? est.currency;
  let v = target === est.currency ? est.amount : convert(est.amount, est.currency, target);
  if (v === null) return null;
  if (est.basis === "posted_max" && target !== est.currency) v = Math.floor(v); // never round above the posted max
  if (monthly) v = v / 12;
  return out(v, target);
}

const EMP_KW: Array<[string, RegExp]> = [["b2b", /\bb2b\b/], ["contract", /\bcontract(or|ing)?\b/], ["freelance", /\bfreelanc/], ["full time", /\bfull time\b/], ["part time", /\bpart time\b/]];

const RULES: Rule[] = [
  { name: "pronouns", test: (n) => /\bpronouns?\b/.test(n), resolve: (f) => str("pronouns", f.pronouns) },
  { name: "first_name", test: (n) => /\bfirst name\b|\bgiven name\b|\bfirstname\b|^first$|preferred (first )?name|\bforename\b/.test(n), resolve: (f) => str("first_name", f.first_name) },
  { name: "last_name", test: (n) => /\blast name\b|\bfamily name\b|\bsurname\b|\blastname\b|^last$/.test(n), resolve: (f) => str("last_name", f.last_name) },
  { name: "full_name", test: (n) => /^(your |full |legal |candidate )?name$|\bfull name\b|\blegal name\b|^your name\b|\bfullname\b/.test(n), resolve: (f) => str("full_name", f.full_name) },
  { name: "email", test: (n, q) => /\be ?mail\b/.test(n) && n.length <= 40 && q.kind !== "checkbox", resolve: (f) => str("email", f.email) },
  { name: "phone", test: (n, q) => /\bphone\b|\bmobile\b|\btelephone\b|\bcell\b/.test(n) && n.length <= 40 && q.kind !== "checkbox", resolve: (f) => str("phone", f.phone) },
  { name: "linkedin", test: (n) => /linkedin/.test(n), resolve: (f) => str("linkedin", f.linkedin) },
  { name: "github", test: (n) => /github/.test(n), resolve: (f) => str("github", f.github) },
  { name: "portfolio", test: (n) => /portfolio/.test(n), resolve: (f) => str("portfolio", f.portfolio ?? f.website) },
  { name: "website", test: (n, q) => /\bwebsite\b|\bweb site\b|personal (site|url|page)|\bhomepage\b|^url$/.test(n) && q.kind !== "checkbox", resolve: (f) => str("website", f.website ?? f.portfolio) },
  {
    name: "over_18",
    test: (n) => /\b(over|above|at least|older than) (the age of )?(18|eighteen)\b|\b18 years (of age|old)\b|\bage of (18|eighteen)\b|legal (working )?age|minimum age/.test(n),
    resolve: (f) => yn("over_18", f.over_18),
  },
  {
    name: "background_check",
    test: (n) => /background (check|screening|investigation|verification)/.test(n),
    resolve: (f) => yn("background_check_ok", f.background_check_ok),
  },
  {
    name: "security_clearance",
    test: (n) => /security clearance|\bclearance\b/.test(n),
    resolve: (f, _n, q) => {
      const v = f.security_clearance;
      if (!v) return null;
      if (isBoolish(q)) return { key: "security_clearance", bool: !/^(none|no|n a|not applicable|nil|0)\b/.test(norm(v)) };
      return { key: "security_clearance", text: v };
    },
  },
  {
    name: "travel",
    test: (n) => /\btravel(l?ing)?\b/.test(n),
    resolve: (f, _n, q) => {
      const pct = f.travel_max_percent;
      if (pct === undefined) return null;
      if (isBoolish(q)) return { key: "travel_max_percent", bool: pct > 0 };
      if (CHOICE_KINDS.has(q.kind)) { const o = pickPercentOption(q.options ?? [], pct); return o ? { key: "travel_max_percent", text: o } : null; }
      return { key: "travel_max_percent", num: pct, text: q.inputType === "number" ? String(pct) : `${pct}%` };
    },
  },
  {
    name: "citizenship",
    test: (n) => /citizenship|nationality|citizen of|are you a citizen|\bcitizen\b/.test(n) && !AUTH_PHRASE.test(n),
    resolve: (f, n, q) => {
      if (!f.citizenship?.length) return null;
      if (isBoolish(q)) { const region = detectRegion(n); const b = region ? citizenOf(f, region) : null; return b === null ? null : { key: "citizenship", bool: b }; }
      return { key: "citizenship", list: f.citizenship, text: f.citizenship.join(", ") };
    },
  },
  // authorization / sponsorship before "location"-ish rules (they mention countries)
  {
    name: "work_authorization",
    test: (n) => AUTH_PHRASE.test(n) || (/sponsor|sponorship|\bvisa\b/.test(n)),
    resolve: (f, n, _q, x) => {
      const authPhrased = AUTH_PHRASE.test(n);
      let region = detectRegion(n);
      // "the country you currently reside in" -> where the candidate lives (citizens are authorized there)
      if (!region && RESIDENCE_PHRASE.test(n) && f.current_country) {
        region = norm(f.current_country);
        if (authPhrased && citizenOf(f, region)) return { key: "citizenship", bool: true };
        if (!authPhrased && citizenOf(f, region)) return { key: "citizenship", bool: false }; // no sponsorship needed at home
      }
      // "the country where this role is located" -> the job's country
      if (!region && ROLE_COUNTRY_PHRASE.test(n) && x.job?.location) region = detectRegion(norm(x.job.location));
      // "eligible to work in one of the countries ..." with no country named: the job's country, if known
      if (!region && authPhrased && x.job?.location) region = detectRegion(norm(x.job.location));
      const rec = region ? lookupAuth(f, region) : null;
      const authorized = rec ? parseAuthorized(rec.value) : null;
      if (authPhrased) {
        if (authorized !== null) return { key: `work_authorization.${rec!.key}`, bool: authorized };
        if (!region && WITHOUT_SPONSOR.test(n) && f.requires_sponsorship !== undefined) return { key: "requires_sponsorship", bool: !f.requires_sponsorship };
        // No country to look up: a candidate who needs sponsorship is not currently eligible there.
        if (!rec && f.requires_sponsorship === true) return { key: "requires_sponsorship", bool: false };
        return null;
      }
      // sponsorship phrased
      if (authorized !== null) return { key: `work_authorization.${rec!.key}`, bool: !authorized };
      return yn("requires_sponsorship", f.requires_sponsorship);
    },
  },
  {
    name: "relocation_assistance",
    test: (n) => /relocation (assistance|package|support|allowance|benefit|bonus|help)|(assist|help|support).*relocat|relocat.*(assist|package|stipend)/.test(n),
    resolve: (f, _n, q) => {
      if (!isBoolish(q) && f.relocation_assistance_note) return { key: "relocation_assistance_note", text: f.relocation_assistance_note };
      return yn("relocation_assistance_needed", f.relocation_assistance_needed);
    },
  },
  {
    name: "relocation",
    test: (n) => /relocat/.test(n),
    resolve: (f, n) => {
      if (f.willing_to_relocate === undefined) return null;
      const m = n.match(/(?:relocat\w*|move|moving) (?:to|within|in|into) (.+)/);
      const regs = f.relocation_regions ?? [];
      if (m && f.willing_to_relocate && regs.length) {
        let any = false; let unknown = true;
        for (const r of regs) { const c = regionCovers(r, m[1]); if (c === true) any = true; if (c !== null) unknown = false; }
        if (any) return { key: "relocation_regions", bool: true };
        return unknown ? null : { key: "relocation_regions", bool: false };
      }
      return yn("willing_to_relocate", f.willing_to_relocate);
    },
  },
  {
    name: "employment_type",
    test: (n) => /employment type|type of (employment|role|contract|engagement)|(full|part) time|\bb2b\b|\bfreelanc|contract(or)? (work|role|basis|position)|\bcontract\b.*\b(open|willing|available|interested)\b|(open|willing|available|interested).*\bcontract/.test(n) && !/contractual|employment agreement/.test(n),
    resolve: (f, n, q) => {
      const types = (f.employment_types ?? []).map(norm);
      if (!types.length) return null;
      const kw = EMP_KW.find(([, re]) => re.test(n));
      const yesNo = (q.options ?? []).some((o) => /^(yes|no)\b/.test(norm(o)));
      if (kw && (yesNo || q.kind === "checkbox")) return { key: "employment_types", bool: types.some((t) => t.includes(kw[0]) || (kw[0] === "contract" && /contract|b2b|freelanc/.test(t))) };
      return { key: "employment_types", list: f.employment_types, text: (f.employment_types ?? []).join(", ") };
    },
  },
  { name: "remote", test: (n) => /\bremote(ly)?\b|work from home/.test(n) && !/\bon site\b|\bonsite\b|office|time zone|timezone|overlap|salary|compensation|monthly/.test(n), resolve: (f) => yn("remote_ok", f.remote_ok) },
  {
    name: "timezone",
    test: (n) => /time ?zones?|overlap|working hours|hours of overlap/.test(n),
    resolve: (f, _n, q) => (isBoolish(q) ? null : str("remote_timezone_overlap", f.remote_timezone_overlap)),
  },
  { name: "notice", test: (n) => /notice period|\bnotice\b.*\b(weeks|days|months)\b|how much notice/.test(n), resolve: (f) => str("notice_period", f.notice_period) },
  { name: "start", test: (n) => /start date|earliest.*start|available to start|when can you start|availability|available from|date available/.test(n), resolve: (f) => str("earliest_start", f.earliest_start) },
  {
    name: "salary",
    test: (n) => /salary|compensation|pay expectation|expected (pay|ctc|rate)|desired (pay|rate)|remuneration/.test(n),
    resolve: (f, n, q, x) => { const r = strategyFact(f, n, q, x.job); return r !== undefined ? r : salaryFact(f, n, q); },
  },
  {
    name: "language_level",
    test: (n, _q, f) => langNames(f).some((l) => hasWord(n, norm(l))) && /level|proficien|fluen|speak|cefr|native/.test(n),
    resolve: (f, n, q) => {
      const item = (f.languages ?? []).find((l) => hasWord(n, norm(langName(l))));
      if (!item) return null;
      const level = langLevel(item);
      if (isBoolish(q)) return { key: "languages", bool: !(level && LOW_LEVEL.test(norm(level))) };
      return level ? { key: "languages", text: level } : null;
    },
  },
  {
    name: "languages",
    test: (n) => /\blanguages?\b/.test(n) && /speak|fluen|proficien|which|what|spoken|know/.test(n),
    resolve: (f) => (langNames(f).length ? { key: "languages", list: langNames(f), text: langNames(f).join(", ") } : null),
  },
  {
    name: "hear",
    test: (n) => /how did you (hear|find|learn)|where did you (hear|find|learn)|referral source|how you heard|source of (application|referral)/.test(n),
    resolve: (f, _n, _q, x) => {
      const v = f.how_did_you_hear;
      if (!v) return null;
      if (v.trim().toLowerCase() !== "auto") return { key: "how_did_you_hear", text: v, list: ["Other"] };
      const ats = ["greenhouse", "lever", "ashby", "workable", "smartrecruiters"].includes((x.job?.source ?? "").toLowerCase());
      return ats
        ? { key: "how_did_you_hear", text: "Company careers page", list: ["Company website", "Careers page", "Careers site", "Corporate website", "Website", "Direct", "Other"] }
        : { key: "how_did_you_hear", text: "Job board", list: ["Job site", "Online job board", "Job posting", "Online", "Other"] };
    },
  },
  {
    name: "referral",
    test: (n) => /\breferred\b|referrer|employee referral|referral name|who referred|\breferral\b/.test(n),
    resolve: (f, _n, q) => {
      if (isBoolish(q)) return f.referral === undefined ? null : { key: "referral", bool: !!f.referral };
      return f.referral ? { key: "referral", text: f.referral } : null;
    },
  },
  {
    name: "previously_employed",
    test: (n) => /(previously|ever|formerly) (been )?(worked|employed)|worked (here|for us|for this company|at \w+) before|former (employee|employer)|previous(ly)? (an )?employee/.test(n),
    resolve: (f, _n, _q, x) => {
      const list = f.previously_employed_at;
      if (!list) return null;
      if (list.length === 0) return { key: "previously_employed_at", bool: false };
      if (!x.company) return null;
      const c = norm(x.company);
      return { key: "previously_employed_at", bool: list.some((e) => { const ne = norm(e); return !!ne && (ne === c || c.includes(ne) || ne.includes(c)); }) };
    },
  },
  {
    name: "skill_years",
    test: (n, _q, f) => skillYears(f, n) !== undefined,
    resolve: (f, n) => { const y = skillYears(f, n); return typeof y === "number" ? { key: "skill_years", num: y, text: String(y) } : null; },
  },
  {
    name: "years",
    test: (n) => /years.*experience|experience.*years|how many years/.test(n) && !/\b(experience|years|yrs) (do you have )?(with|in|using|working|building|developing|managing|as)\b/.test(n),
    resolve: (f) => (f.years_experience === undefined ? null : { key: "years_experience", num: f.years_experience, text: String(f.years_experience) }),
  },
  { name: "current_company", test: (n) => /current (company|employer|organi[sz]ation)|\bemployer\b|present company|^company$|^org$|^organi[sz]ation$/.test(n), resolve: (f) => str("current_company", f.current_company) },
  { name: "current_title", test: (n) => /current (job |position |role )?(title|role|position)|present (title|role)|(most recent|latest|last) (job |position |role )?(title|role|position)|^job title$|^title$/.test(n), resolve: (f) => str("current_title", f.current_title) },
  {
    name: "education",
    test: (n, q) => (/highest (level of )?(education|degree|qualification)|level of education|education level|\bdegree\b|field of study|\bmajor\b|area of study|\b(school|university|college|institution)\b|graduation|graduat(ed|e) (in|year)/.test(n)) && !/high school/.test(n) && !isBoolish(q),
    resolve: (f, n, q) => {
      const e = f.education?.length ? eduItem(f.education[0]) : null;
      if (!e) return null;
      if (/graduation|graduat(ed|e) (in|year)/.test(n)) return e.year === undefined ? null : { key: "education", text: String(e.year), num: Number(e.year) || undefined };
      if (/field of study|\bmajor\b|area of study/.test(n)) return str("education", e.field);
      if (/\b(school|university|college|institution)\b/.test(n)) return str("education", e.school);
      if (!e.degree) return null;
      return { key: "education", text: e.degree, list: degreeVariants(e.degree) };
    },
  },
  {
    // "Where do you plan on working from?" -> where the candidate lives (+ open to relocation)
    name: "work_from",
    test: (n) => /where (do|will|would) you (plan|intend|expect|like|want)( on| to)? (work|working|be based|be located)|planned (work )?location|where (will|would) you (be )?(work|working) from|location you (plan|intend) to work from/.test(n),
    resolve: (f, _n, q) => {
      const loc = f.location ?? ([f.current_city, f.current_country].filter(Boolean).join(", ") || undefined);
      if (!loc) return null;
      if ((q.kind === "text" || q.kind === "textarea") && f.willing_to_relocate) return { key: "location", text: `${loc} (open to relocation)` };
      return { key: "location", text: loc };
    },
  },
  {
    // "Are you (currently) located/based in the US?" -> compare with where the candidate lives
    name: "located_in",
    test: (n, q) => isBoolish(q) && /^(are|do) you (currently )?(located|based|living|residing|reside|live) in\b/.test(n) && !!detectRegion(n),
    resolve: (f, n) => {
      const region = detectRegion(n);
      if (!region || !f.current_country) return null;
      const here = norm(f.current_country);
      const names = ALIASES[region] ?? [region];
      return { key: "current_country", bool: names.includes(here) || (region === "eu" && EU_MEMBERS.includes(here)) };
    },
  },
  {
    name: "location",
    test: (n) => /\blocation\b|\bcity\b|where (are you|do you) (based|located|live)|country of residence|current country|place of residence|\bresidence\b|\bcountry\b|\baddress\b/.test(n),
    resolve: (f, n) => {
      const country = /\bcountry\b/.test(n) && !/\bcity\b/.test(n);
      const city = /\bcity\b/.test(n) && !/\bcountry\b/.test(n);
      if (country) return str("current_country", f.current_country ?? f.location);
      if (city) return str("current_city", f.current_city ?? f.location);
      return str("location", f.location ?? ([f.current_city, f.current_country].filter(Boolean).join(", ") || undefined));
    },
  },
  { name: "eeo", test: (n) => EEO_RE.test(n), resolve: (f) => ({ key: "eeo_default", text: f.eeo_default ?? "Decline to self-identify" }) },
];

const stripQ = (s: string) => norm(s);

function findAnswersFact(facts: ProfileFacts, texts: string[]): Fact | null {
  const map = facts.answers;
  if (!map) return null;
  let best: { k: string; v: string } | null = null;
  for (const [k, v] of Object.entries(map)) {
    const nk = norm(k);
    if (!nk) continue;
    if (texts.some((t) => t.includes(nk)) && (!best || nk.length > norm(best.k).length)) best = { k, v };
  }
  return best ? toFactFromString(`answers.${best.k}`, best.v) : null;
}

function isBoolish(q: Question): boolean {
  return q.kind === "checkbox" || ((q.kind === "radio" || q.kind === "select" || q.kind === "buttons" || q.kind === "combobox") && ((q.options ?? []).some((o) => /^(yes|no)\b/.test(norm(o))) || !!affirmOnly(q)));
}

const BARE_CONFIRM = /^(i )?(acknowledge|confirm|agree|accept)( (and |or )?(acknowledge|confirm|agree|accept))?$/;
/** The only real option of a choice control, when it is an affirmation ("Yes", "I acknowledge", "Acknowledge/Confirm"). */
function affirmOnly(q: Question): string | null {
  if (q.kind === "checkbox" || q.kind === "text" || q.kind === "textarea") return null;
  const opts = (q.options ?? []).filter((o) => !isPlaceholderOption(o));
  return opts.length === 1 && /^(yes|i (confirm|agree|acknowledge|accept|have read|understand)|acknowledge|confirm|agree|accept|i do)\b/.test(norm(opts[0])) ? opts[0] : null;
}

/** EEO choice: the per-field eeo value (or eeo_default); prefers a "decline" option; never guesses a demographic. */
function answerEeo(q: Question, facts: ProfileFacts, n: string): Answer | null {
  const sub = /disabilit/.test(n) ? "disability" : /veteran|military/.test(n) ? "veteran" : /\brace\b|ethnic|hispanic|latino/.test(n) ? "race" : /\b(gender|sex)\b|transgender/.test(n) ? "gender" : null;
  const deflt = (sub ? facts.eeo?.[sub] : undefined) ?? facts.eeo_default ?? "Decline to self-identify";
  const opts = q.options ?? [];
  if (q.kind === "checkbox") return null; // never tick a demographic box
  if (CHOICE_KINDS.has(q.kind) || q.kind === "checkboxgroup") {
    const decline = opts.find((o) => !isPlaceholderOption(o) && DECLINE.test(norm(o)));
    const chosen = DECLINE.test(norm(deflt)) ? decline ?? chooseOption(opts, { text: deflt }) : chooseOption(opts, { text: deflt }) ?? decline;
    if (!chosen) return null;
    return q.kind === "checkboxgroup" ? { kind: "options", options: [chosen] } : { kind: "option", option: chosen };
  }
  return { kind: "text", value: deflt };
}

function candidateTexts(q: Question): string[] {
  return [stripQ(q.label), ...(q.hints ?? []).map(hintWords)].filter((t) => t);
}

function resolveRules(q: Question, ctx: AnswerContext): { answer: Answer | null; factKey?: string; matched: boolean } {
  const texts = candidateTexts(q);
  const labelN = texts[0] ?? "";
  const textsToTry = labelN ? [labelN, ...texts.slice(1)] : texts;

  // marketing / paid guard (only on opt-in style controls)
  if (labelN && MARKETING.test(labelN) && (q.kind === "checkbox" || (isBoolish(q) && !/how did you|where did you|hear/.test(labelN)))) {
    return q.kind === "checkbox"
      ? { answer: { kind: "check", checked: false }, matched: true, factKey: "policy:no-marketing" }
      : { answer: build(q, { key: "policy:no-marketing", bool: false }), matched: true, factKey: "policy:no-marketing" };
  }

  // Legal terms beyond submitting an application (arbitration, waivers, NDAs, fees, contracts)
  // are never accepted automatically, not even via facts.answers: the founder decides.
  if (labelN && LEGAL_HARD.test(labelN)) return { answer: null, matched: true, factKey: "policy:legal-terms-founder" };
  if (labelN && (ARBITRATION.test(labelN) || (TERMS_ACK.test(labelN) && (q.kind === "checkbox" || isBoolish(q))))) {
    const pol = ctx.facts.consent_policy;
    const wantsArb = ARBITRATION.test(labelN);
    const accepted = wantsArb ? pol?.arbitration === "accept" : pol?.terms_acknowledgement === "accept";
    const certifyToo = /certif|truthful|accurate/.test(labelN);
    const okCertify = !certifyToo || pol?.certify_truthful === "yes";
    const boolKind = q.kind === "checkbox" || isBoolish(q);
    if (accepted && okCertify && boolKind && !MARKETING.test(labelN)) {
      return { answer: q.kind === "checkbox" ? { kind: "check", checked: true } : build(q, { key: "consent_policy", bool: true }), matched: true, factKey: wantsArb ? "consent_policy.arbitration" : "consent_policy.terms_acknowledgement" };
    }
    if (wantsArb || /terms of (service|use)/.test(labelN)) return { answer: null, matched: true, factKey: "policy:legal-terms-founder" };
  }

  // founder-approved answers win over rules
  const ans = findAnswersFact(ctx.facts, [labelN]);
  if (ans) return { answer: build(q, ans), factKey: ans.key, matched: true };

  // Bare "Acknowledge/Confirm" / "I confirm" controls: a truthful confirmation, ticked per consent_policy.certify_truthful.
  if (labelN && BARE_CONFIRM.test(labelN) && (q.kind === "checkbox" || isBoolish(q) || affirmOnly(q))) {
    if (ctx.facts.consent_policy?.certify_truthful !== "yes") return { answer: null, matched: true, factKey: "policy:certify-founder" };
    const a: Answer | null = q.kind === "checkbox" ? { kind: "check", checked: true } : affirmOnly(q) ? { kind: "option", option: affirmOnly(q)! } : build(q, { key: "consent_policy.certify_truthful", bool: true });
    return { answer: a, matched: true, factKey: "consent_policy.certify_truthful" };
  }

  // "I certify the information is accurate": only when the founder opted in (consent_policy.certify_truthful: yes).
  const CERTIFY = /certif|truthful|accurate|true and (correct|complete)|information (provided )?(is|are) (true|accurate|correct)/;
  const CERTIFY_HARD = /\bterms\b|arbitrat|background|non[- ]?compete|\bcosts?\b|\bfees?\b|waive|\bnda\b/;
  if (q.kind === "checkbox" && labelN && CERTIFY.test(labelN) && !CERTIFY_HARD.test(labelN)) {
    return ctx.facts.consent_policy?.certify_truthful === "yes"
      ? { answer: { kind: "check", checked: true }, matched: true, factKey: "consent_policy.certify_truthful" }
      : { answer: null, matched: true, factKey: "policy:certify-founder" };
  }

  // Commitment-style checkbox that is not purely a privacy/data-processing consent: founder decides.
  if (q.kind === "checkbox" && labelN && RISKY_COMMIT.test(labelN) && !(DATA_CONSENT.test(labelN) && !/\bterms\b|arbitrat|certif|background|non[- ]?compete|\bcosts?\b|\bfees?\b/.test(labelN))) {
    return { answer: null, matched: true, factKey: "policy:commitment-founder" };
  }

  for (const t of textsToTry) {
    // free-text cover letter / why us
    if ((q.kind === "textarea" || q.kind === "text") && COVER_RE.test(t) && !EEO_RE.test(t) && !/\b(first|last|full) name\b/.test(t)) {
      if (!ctx.coverLetter.trim()) return { answer: null, matched: true };
      if (q.maxLength && q.maxLength > 0 && ctx.coverLetter.length > q.maxLength) return { answer: null, matched: true };
      return { answer: { kind: "text", value: ctx.coverLetter }, factKey: "cover_letter", matched: true };
    }
    for (const rule of RULES) {
      if (!rule.test(t, q, ctx.facts)) continue;
      if (rule.name === "eeo") return { answer: answerEeo(q, ctx.facts, t), factKey: "eeo", matched: true };
      const fact = rule.resolve(ctx.facts, t, q, { company: ctx.company, job: ctx.job });
      return { answer: fact ? build(q, fact) : null, factKey: fact?.key, matched: true };
    }
    // data-processing consent for this application only
    if ((q.kind === "checkbox" || (isBoolish(q) && /consent|privacy|gdpr|data (processing|protection)/.test(t))) && DATA_CONSENT.test(t)) {
      if (ctx.facts.consent_policy?.privacy_data_processing === false) return { answer: null, matched: true, factKey: "policy:data-consent-off" };
      const single = affirmOnly(q);
      return { answer: single && q.kind !== "checkbox" ? { kind: "option", option: single } : build(q, { key: "policy:data-consent", bool: true }), factKey: "policy:data-consent", matched: true };
    }
  }
  return { answer: null, matched: false };
}

// ---------------------------------------------------------------- LLM mapper (mapping only)
function factCatalogue(facts: ProfileFacts): Map<string, Fact> {
  const m = new Map<string, Fact>();
  const skip = new Set(["answers", "work_authorization", "eeo_default", "eeo", "consent_policy"]);
  const put = (k: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (typeof v === "string") m.set(k, toFactFromString(k, v));
    else if (typeof v === "number") m.set(k, { key: k, num: v, text: String(v) });
    else if (typeof v === "boolean") m.set(k, { key: k, bool: v });
    else if (Array.isArray(v)) {
      const items = v.map((x) => (typeof x === "object" && x ? Object.values(x as object).filter((y) => y !== undefined).join(" ") : String(x)));
      m.set(k, { key: k, list: items, text: items.join(", ") });
    } else if (typeof v === "object") for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) if (typeof v2 !== "object") put(`${k}.${k2}`, v2);
  };
  for (const [k, v] of Object.entries(facts as unknown as Record<string, unknown>)) if (!skip.has(k)) put(k, v);
  for (const [k, v] of Object.entries(facts.work_authorization ?? {})) {
    const a = parseAuthorized(v);
    m.set(`work_authorization.${k}`, a === null ? { key: `work_authorization.${k}`, text: v } : { key: `work_authorization.${k}`, bool: a, text: v });
  }
  for (const [k, v] of Object.entries(facts.answers ?? {})) m.set(`answers.${k}`, toFactFromString(`answers.${k}`, v));
  return m;
}

const MAP_SYSTEM = `You map ONE job-application screening question to ONE key of the candidate's fact sheet.
You never write answers. You only return the fact key (exactly as listed) that truthfully answers the question, or null when no listed key clearly answers it.
For choice questions you may also return the option label (exactly as listed) that corresponds to the fact, or null.`;

async function resolveWithLlm(q: Question, ctx: AnswerContext, remember?: (m: Mapping) => void): Promise<{ answer: Answer | null; factKey?: string }> {
  if (!ctx.llm || q.kind === "file") return { answer: null };
  const cat = factCatalogue(ctx.facts);
  if (cat.size === 0) return { answer: null };
  const keys = [...cat.keys()];
  const prompt = [
    "Question to map:",
    untrusted("question", `${q.label}\nType: ${q.kind}\nOptions: ${(q.options ?? []).join(" | ")}`, 2000),
    "Allowed fact keys:",
    keys.join("\n"),
    'Return JSON {"factKey": <one allowed key or null>, "option": <one listed option or null>}.',
  ].join("\n\n");
  let out: { factKey?: unknown; option?: unknown };
  try {
    out = await ctx.llm.json<{ factKey?: unknown; option?: unknown }>({
      system: `${MAP_SYSTEM}\n\n${DATA_RULES}`,
      prompt,
      tier: "fast",
      stage: "form_map",
      timeoutMs: 60_000,
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["factKey", "option"],
        properties: { factKey: { type: ["string", "null"] }, option: { type: ["string", "null"] } },
      },
    });
  } catch (e) {
    log.warn("apply: llm question mapper failed", { err: String((e as Error)?.message ?? e).slice(0, 120) });
    return { answer: null };
  }
  // Validate against allowlists. Anything the model made up is discarded.
  if (out && typeof out === "object" && (out.factKey === null || (typeof out.factKey === "string" && cat.has(out.factKey)))) {
    remember?.({ factKey: (out.factKey as string | null) ?? null, option: typeof out.option === "string" ? out.option : null });
  }
  if (typeof out?.factKey !== "string" || !cat.has(out.factKey)) return { answer: null };
  const fact = cat.get(out.factKey)!;
  const answer = build(q, fact);
  if (!answer) return { answer: null };
  // A model-supplied option must agree with what the fact itself yields; it cannot override it.
  if (answer.kind === "option" && typeof out.option === "string" && (q.options ?? []).includes(out.option) && out.option !== answer.option) {
    return { answer: null };
  }
  return { answer, factKey: out.factKey };
}

// ---------------------------------------------------------------- batched mapper (one call per form page)
type Mapping = { factKey: string | null; option: string | null };

function mapCacheKey(q: Question, keys: string[]): string {
  const opts = (q.options ?? []).map(norm).join("|");
  return `form_map:${createHash("sha256").update(`${norm(q.label)}\n${q.kind}\n${opts}\n${(q.hints ?? []).map(hintWords).join(" ")}\n${keys.join(",")}`).digest("hex").slice(0, 40)}`;
}

/** Validate a (possibly cached) mapping against the fact catalogue: the value always comes from facts. */
function answerFromMapping(q: Question, cat: Map<string, Fact>, m: Mapping | null): { answer: Answer | null; factKey?: string } {
  if (!m || typeof m.factKey !== "string" || !cat.has(m.factKey)) return { answer: null };
  const answer = build(q, cat.get(m.factKey)!);
  if (!answer) return { answer: null };
  if (answer.kind === "option" && typeof m.option === "string" && (q.options ?? []).includes(m.option) && m.option !== answer.option) return { answer: null };
  return { answer, factKey: m.factKey };
}

const BATCH_MAP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["r"],
  properties: {
    r: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["i", "factKey", "option"],
        properties: { i: { type: "integer" }, factKey: { type: ["string", "null"] }, option: { type: ["string", "null"] } },
      },
    },
  },
};

/**
 * Maps several unmatched questions with ONE LLM call (cached per question text + fact keys).
 * Same guarantees as the single mapper: the model only names fact keys, values come from facts.
 */
async function mapManyWithLlm(qs: Question[], ctx: AnswerContext): Promise<{ answer: Answer | null; factKey?: string }[]> {
  const none = qs.map(() => ({ answer: null as Answer | null }));
  if (!qs.length) return none;
  const cat = factCatalogue(ctx.facts);
  if (cat.size === 0) return none;
  const keys = [...cat.keys()];
  const out: { answer: Answer | null; factKey?: string }[] = [...none];
  const todo: number[] = [];
  qs.forEach((q, i) => {
    const hit = ctx.mapCache?.get(mapCacheKey(q, keys)) as Mapping | null | undefined;
    if (hit) out[i] = answerFromMapping(q, cat, hit);
    else todo.push(i);
  });
  if (!todo.length || !ctx.llm) return out;
  if (todo.length === 1) {
    const i = todo[0];
    const r = await resolveWithLlm(qs[i], ctx, (m) => ctx.mapCache?.put(mapCacheKey(qs[i], keys), m));
    out[i] = r;
    return out;
  }
  const body = todo.map((i, k) => `[${k}] ${qs[i].label}\nType: ${qs[i].kind}${(qs[i].options ?? []).length ? `\nOptions: ${(qs[i].options ?? []).slice(0, 30).join(" | ")}` : ""}`).join("\n\n");
  const prompt = [
    "Questions to map (numbered):",
    untrusted("questions", body, 8000),
    "Allowed fact keys:",
    keys.join("\n"),
    'Return JSON {"r": [{"i": <question number>, "factKey": <one allowed key or null>, "option": <one listed option or null>}]}, one item per question.',
  ].join("\n\n");
  let res: { r?: { i?: unknown; factKey?: unknown; option?: unknown }[] };
  try {
    res = await ctx.llm.json({ system: `${MAP_SYSTEM}\n\n${DATA_RULES}`, prompt, tier: "fast", stage: "form_map", timeoutMs: 90_000, schema: BATCH_MAP_SCHEMA });
  } catch (e) {
    log.warn("apply: llm question mapper failed", { err: String((e as Error)?.message ?? e).slice(0, 120) });
    return out;
  }
  const got = new Map<number, Mapping>();
  for (const x of Array.isArray(res?.r) ? res.r : []) {
    if (typeof x?.i !== "number" || !Number.isInteger(x.i) || x.i < 0 || x.i >= todo.length || got.has(x.i)) continue;
    got.set(x.i, { factKey: typeof x.factKey === "string" ? x.factKey : null, option: typeof x.option === "string" ? x.option : null });
  }
  todo.forEach((i, k) => {
    const m = got.get(k) ?? { factKey: null, option: null };
    // Negative answers are cached too: an unmappable question is not re-asked tomorrow.
    if (m.factKey === null || cat.has(m.factKey)) ctx.mapCache?.put(mapCacheKey(qs[i], keys), m);
    out[i] = answerFromMapping(qs[i], cat, m);
  });
  return out;
}

/**
 * Resolve all questions of a form page: deterministic rules first, then ONE batched LLM mapping
 * call for the REQUIRED leftovers only (optional unknown fields are simply left blank).
 */
export async function resolveQuestions(qs: Question[], ctxIn: AnswerContext): Promise<Resolved[]> {
  const ctx: AnswerContext = { ...ctxIn, facts: stripTodos(ctxIn.facts) };
  const out: Resolved[] = [];
  const pending: number[] = [];
  qs.forEach((q, i) => {
    const r = resolveRules(q, ctx);
    if (r.matched) {
      out[i] = r.answer ? { answer: r.answer, source: r.factKey && r.factKey.startsWith("answers.") ? "answers" : "rule", factKey: r.factKey } : { answer: null, source: "none", factKey: r.factKey };
    } else {
      out[i] = { answer: null, source: "none" };
      if (q.required && q.kind !== "file") pending.push(i);
    }
  });
  if (pending.length) {
    const mapped = await mapManyWithLlm(pending.map((i) => qs[i]), ctx);
    pending.forEach((i, k) => { if (mapped[k].answer) out[i] = { answer: mapped[k].answer, source: "llm", factKey: mapped[k].factKey }; });
  }
  return out;
}

/** True when the question would be answered with the cover letter (so the letter is only written when needed). */
export function wantsCoverLetter(q: Question): boolean {
  if (q.kind !== "textarea" && q.kind !== "text") return false;
  return candidateTexts(q).some((t) => COVER_RE.test(t) && !EEO_RE.test(t) && !/\b(first|last|full) name\b/.test(t));
}

// ---------------------------------------------------------------- public API
export async function resolveQuestion(q: Question, ctxIn: AnswerContext): Promise<Resolved> {
  // Unconfirmed ("TODO") facts are missing facts: they can never reach a form.
  const ctx: AnswerContext = { ...ctxIn, facts: stripTodos(ctxIn.facts) };
  const r = resolveRules(q, ctx);
  if (r.matched) {
    return r.answer ? { answer: r.answer, source: r.factKey && r.factKey.startsWith("answers.") ? "answers" : "rule", factKey: r.factKey } : { answer: null, source: "none", factKey: r.factKey };
  }
  const l = await resolveWithLlm(q, ctx);
  return l.answer ? { answer: l.answer, source: "llm", factKey: l.factKey } : { answer: null, source: "none" };
}

export async function answerQuestion(q: Question, ctx: AnswerContext): Promise<Answer | null> {
  return (await resolveQuestion(q, ctx)).answer;
}

/** Human-readable value of an answer for the audit trail. */
export function describeAnswer(a: Answer): string {
  switch (a.kind) {
    case "text": return a.value.length > 200 ? `${a.value.slice(0, 200)}…` : a.value;
    case "option": return a.option;
    case "options": return a.options.join(", ");
    case "check": return a.checked ? "checked" : "unchecked";
  }
}
