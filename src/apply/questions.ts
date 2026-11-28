import type { ProfileFacts } from "../types.js";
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
const LEGAL_TERMS = /arbitrat|waive|waiver|class action|binding agreement|terms of (service|use)|non[- ]?compete|non[- ]?disclosure|\bnda\b|non[- ]?solicit|indemnif|liabilit|\bfee\b|\bfees\b|payment|pay (a|the|for)|purchase|subscription|contract(ual)? terms|employment agreement/;
const COVER_RE = /^why\b|(made|makes) you (want|curious|interested|apply)|want to (work|join) (at|with|us)|cover letter|why (do you|would you|are you|us\b|this|our|work|join)|motivation|motivated|additional information|anything else|tell us (more )?about (yourself|you)|introduce yourself|message (to|for) (the )?(hiring|team|recruiter)|what (interests|excites|attracts) you|a bit about yourself|\babout you\b|\bnotes?\b|comments?\b|why.*(interested|apply)/;
const EEO_RE = /\b(gender|sex)\b|\brace\b|ethnic|hispanic|latino|veteran|military|disabilit|sexual orientation|transgender|lgbt|protected (class|veteran)|demographic|self identif|\bsexuality\b/;
const AUTH_PHRASE = /authori[sz]ed|authori[sz]ation|eligible to work|legally (able|entitled|permitted|allowed|work)|right to work|work permit|permission to work|allowed to work|legal right/;
const WITHOUT_SPONSOR = /without (the need for |requiring |needing |any )?(visa )?sponsor|no (visa )?sponsorship (needed|required)/;

type Rule = { name: string; test: (n: string, q: Question) => boolean; resolve: (f: ProfileFacts, n: string, q: Question) => Fact | null };

const str = (key: string, v: string | undefined | null): Fact | null => (v ? { key, text: v } : null);
const yn = (key: string, v: boolean | undefined): Fact | null => (v === undefined ? null : { key, bool: v });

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
  // authorization / sponsorship before "location"-ish rules (they mention countries)
  {
    name: "work_authorization",
    test: (n) => AUTH_PHRASE.test(n) || (/sponsor|\bvisa\b/.test(n)),
    resolve: (f, n) => {
      const authPhrased = AUTH_PHRASE.test(n);
      const region = detectRegion(n);
      const rec = region ? lookupAuth(f, region) : null;
      const authorized = rec ? parseAuthorized(rec.value) : null;
      if (authPhrased) {
        if (authorized !== null) return { key: `work_authorization.${rec!.key}`, bool: authorized };
        if (!region && WITHOUT_SPONSOR.test(n) && f.requires_sponsorship !== undefined) return { key: "requires_sponsorship", bool: !f.requires_sponsorship };
        return null;
      }
      // sponsorship phrased
      if (authorized !== null) return { key: `work_authorization.${rec!.key}`, bool: !authorized };
      return yn("requires_sponsorship", f.requires_sponsorship);
    },
  },
  { name: "relocation", test: (n) => /relocat/.test(n), resolve: (f) => yn("willing_to_relocate", f.willing_to_relocate) },
  { name: "remote", test: (n) => /\bremote(ly)?\b|work from home/.test(n) && !/\bon site\b|\bonsite\b|office/.test(n), resolve: (f) => yn("remote_ok", f.remote_ok) },
  { name: "notice", test: (n) => /notice period|\bnotice\b.*\b(weeks|days|months)\b|how much notice/.test(n), resolve: (f) => str("notice_period", f.notice_period) },
  { name: "start", test: (n) => /start date|earliest.*start|available to start|when can you start|availability|available from|date available/.test(n), resolve: (f) => str("earliest_start", f.earliest_start) },
  {
    name: "salary",
    test: (n) => /salary|compensation|pay expectation|expected (pay|ctc|rate)|desired (pay|rate)|remuneration/.test(n),
    resolve: (f, _n, q) => {
      if (q.inputType === "number" && f.salary_expectation_usd_year !== undefined) return { key: "salary_expectation_usd_year", num: f.salary_expectation_usd_year };
      if (f.salary_expectation) return { key: "salary_expectation", text: f.salary_expectation };
      if (f.salary_expectation_usd_year !== undefined) return { key: "salary_expectation_usd_year", num: f.salary_expectation_usd_year, text: String(f.salary_expectation_usd_year) };
      return null;
    },
  },
  {
    name: "languages",
    test: (n) => /\blanguages?\b/.test(n) && /speak|fluen|proficien|which|what|spoken|know/.test(n),
    resolve: (f) => (f.languages?.length ? { key: "languages", list: f.languages, text: f.languages.join(", ") } : null),
  },
  { name: "hear", test: (n) => /how did you (hear|find|learn)|where did you (hear|find|learn)|referral source|how you heard|source of (application|referral)/.test(n), resolve: (f) => str("how_did_you_hear", f.how_did_you_hear) },
  {
    name: "years",
    test: (n) => /years.*experience|experience.*years|how many years/.test(n) && !/\b(experience|years|yrs) (do you have )?(with|in|using|working|building|developing|managing|as)\b/.test(n),
    resolve: (f) => (f.years_experience === undefined ? null : { key: "years_experience", num: f.years_experience, text: String(f.years_experience) }),
  },
  { name: "current_company", test: (n) => /current (company|employer|organi[sz]ation)|\bemployer\b|present company|^company$|^org$|^organi[sz]ation$/.test(n), resolve: (f) => str("current_company", f.current_company) },
  { name: "current_title", test: (n) => /current (job |position |role )?(title|role|position)|present (title|role)|^job title$|^title$/.test(n), resolve: (f) => str("current_title", f.current_title) },
  { name: "location", test: (n) => /\blocation\b|\bcity\b|where (are you|do you) (based|located|live)|country of residence|current country|place of residence|\bresidence\b|\bcountry\b|\baddress\b/.test(n), resolve: (f) => str("location", f.location) },
  {
    name: "eeo",
    test: (n) => EEO_RE.test(n),
    resolve: (f) => ({ key: "eeo_default", text: f.eeo_default ?? "Decline to self-identify" }),
  },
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
  return q.kind === "checkbox" || ((q.kind === "radio" || q.kind === "select" || q.kind === "buttons") && (q.options ?? []).some((o) => /^(yes|no)\b/.test(norm(o))));
}

/** EEO choice: prefer a "decline" option, else the option matching eeo_default; never guess a demographic. */
function answerEeo(q: Question, facts: ProfileFacts): Answer | null {
  const deflt = facts.eeo_default ?? "Decline to self-identify";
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
  if (labelN && LEGAL_TERMS.test(labelN)) return { answer: null, matched: true, factKey: "policy:legal-terms-founder" };

  // founder-approved answers win over rules
  const ans = findAnswersFact(ctx.facts, [labelN]);
  if (ans) return { answer: build(q, ans), factKey: ans.key, matched: true };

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
      if (!rule.test(t, q)) continue;
      if (rule.name === "eeo") return { answer: answerEeo(q, ctx.facts), factKey: "eeo_default", matched: true };
      const fact = rule.resolve(ctx.facts, t, q);
      return { answer: fact ? build(q, fact) : null, factKey: fact?.key, matched: true };
    }
    // data-processing consent for this application only
    if ((q.kind === "checkbox" || (isBoolish(q) && /consent|privacy|gdpr|data (processing|protection)/.test(t))) && DATA_CONSENT.test(t)) {
      return { answer: build(q, { key: "policy:data-consent", bool: true }), factKey: "policy:data-consent", matched: true };
    }
  }
  return { answer: null, matched: false };
}

// ---------------------------------------------------------------- LLM mapper (mapping only)
function factCatalogue(facts: ProfileFacts): Map<string, Fact> {
  const m = new Map<string, Fact>();
  const skip = new Set(["answers", "work_authorization", "eeo_default"]);
  for (const [k, v] of Object.entries(facts as unknown as Record<string, unknown>)) {
    if (skip.has(k) || v === undefined || v === null) continue;
    if (typeof v === "string") m.set(k, toFactFromString(k, v));
    else if (typeof v === "number") m.set(k, { key: k, num: v, text: String(v) });
    else if (typeof v === "boolean") m.set(k, { key: k, bool: v });
    else if (Array.isArray(v)) m.set(k, { key: k, list: v.map(String), text: v.join(", ") });
  }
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

async function resolveWithLlm(q: Question, ctx: AnswerContext): Promise<{ answer: Answer | null; factKey?: string }> {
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

// ---------------------------------------------------------------- public API
export async function resolveQuestion(q: Question, ctx: AnswerContext): Promise<Resolved> {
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
