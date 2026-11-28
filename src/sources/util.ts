// Shared helpers for normalising postings: remote/relocation detection, salary
// parsing, HTML -> text, term matching. Treat all inputs as untrusted data.
import { stripHtml } from "../core/normalize.js";
import type { JobPosting } from "../types.js";

export const DESC_MAX = 20_000;

const REL_NEG =
  /\b(no|not|without|unable to|cannot|can't|can not|won't|will not|do not|don't|does not|doesn't|unfortunately)\b[^.\n]{0,40}\b(visa|sponsor|sponsorship|relocation|relocate)\b|\b(visa )?sponsorship\b[^.\n]{0,25}\b(is |are )?(not|unavailable)\b|\bno (visa|relocation|sponsorship)\b/i;
const REL_POS =
  /\brelocat(e|ion|ing)\b|\bvisa[- ]?(sponsor|support|assist)|\bsponsor(s|ship|ing)?\b[^.\n]{0,20}\b(visa|work permit|work authori[sz]ation)|\b(we|will|can|able to) sponsor\b|\bwork permit (support|sponsor|assist)|\bblue card\b|\bimmigration (support|assistance|sponsor)|\bhighly skilled migrant\b|\bvisa\b.{0,10}\bprovided\b/i;

/** true = relocation/visa support mentioned; false = explicitly not offered; null = unknown. */
export function detectRelocation(...texts: (string | null | undefined)[]): boolean | null {
  const t = texts.filter(Boolean).join("\n");
  if (!t) return null;
  const pos = REL_POS.test(t);
  const neg = REL_NEG.test(t);
  if (neg && !/\brelocation (package|assistance|support|bonus|budget|allowance)\b/i.test(t)) return false;
  if (pos) return true;
  return null;
}

const REMOTE_LOC = /\bremote\b|\banywhere\b|\bworldwide\b|\bwork from home\b|\bwfh\b|\bdistributed\b|\btelecommut/i;
const REMOTE_DESC =
  /\b(fully|100%|completely|globally|global)[- ]remote\b|\bremote[- ](first|friendly|only|position|role|job|work)\b|\bwork(s|ing)? remotely\b|\bwork from (anywhere|home)\b|\bremote within\b|\b(this|a) remote\b|\bremote \(/i;
const NOT_REMOTE = /\b(not|non|no)[- ]remote\b|\bon-?site only\b|\bremote work is not\b/i;

/** Location/title-based remote check (strong signal). */
export function locationLooksRemote(location: string, title = ""): boolean {
  return REMOTE_LOC.test(location) || /\(remote\)|\bremote\b/i.test(title);
}

/** true when location/title says remote or the description clearly says so; null when unknown. */
export function detectRemote(location: string, title: string, description = ""): boolean | null {
  if (locationLooksRemote(location, title)) return true;
  if (NOT_REMOTE.test(description)) return null;
  if (REMOTE_DESC.test(description)) return true;
  return null;
}

// ------------------------------------------------------------------ salary

export interface Salary {
  min: number | null;
  max: number | null;
  currency: string | null;
}
const NO_SALARY: Salary = { min: null, max: null, currency: null };

const CUR_SYMBOL: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "₹": "INR", "¥": "JPY", "₪": "ILS", "zł": "PLN", "₺": "TRY", "kr": "SEK", "chf": "CHF" };
const CUR_CODE = /\b(USD|EUR|GBP|CAD|AUD|CHF|SEK|NOK|DKK|PLN|INR|BRL|JPY|ILS|NZD|SGD|AED|TRY|CZK)\b/i;

function toNumber(raw: string, k: boolean): number | null {
  let s = raw.trim();
  if (!s) return null;
  // "60.000" (EU thousands) vs "60.5" (decimal): treat 3 digits after a dot/comma as thousands separator.
  s = s.replace(/[.,](?=\d{3}(\D|$))/g, "");
  s = s.replace(",", ".");
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return k ? Math.round(n * 1000) : Math.round(n);
}

/** Parse free-text salary like "$80,000 - $120,000", "€60k–80k", "USD 100000/yr". Hourly/monthly is annualised. */
export function parseSalaryText(input: string | null | undefined): Salary {
  if (!input) return NO_SALARY;
  const text = input.replace(/ /g, " ");
  const sym = /([$€£₹¥₪₺])/.exec(text)?.[1];
  const code = CUR_CODE.exec(text)?.[1]?.toUpperCase();
  const currency = code ?? (sym ? CUR_SYMBOL[sym] : null) ?? null;
  const nums = [...text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(k\b)?/gi)].map((m) => toNumber(m[1], !!m[2]));
  const vals = nums.filter((n): n is number => n !== null && n > 0);
  if (!vals.length) return NO_SALARY;
  // "80-120k": a trailing k applies to both ends.
  let [min, max] = [vals[0], vals.length > 1 ? vals[1] : null];
  if (max !== null && /\d\s*-\s*\d+\s*k\b/i.test(text) && min < 1000 && max >= 1 && max < 1000) min *= 1000, (max *= 1000);
  // hourly x160 h/month, daily x21 days/month (founder rule), annualised
  const factor = /(per hour|\/ ?h(ou)?r\b|hourly)/i.test(text) ? 1920 : /(per day|\/ ?day\b|daily rate|\bdaily\b)/i.test(text) ? 252 : /(per month|\/ ?mo(nth)?\b|monthly)/i.test(text) ? 12 : 1;
  min *= factor;
  if (max !== null) max *= factor;
  if (max !== null && max < min) [min, max] = [max, min];
  if (min < 100 && factor === 1) return NO_SALARY; // not a salary (e.g. "3 days")
  return { min, max, currency };
}

/** Normalise a structured amount into an annual figure. */
export function annualise(amount: number | null | undefined, period: string | null | undefined): number | null {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) return null;
  const p = (period ?? "year").toLowerCase();
  if (p.startsWith("hour")) return Math.round(amount * 1920);
  if (p.startsWith("day")) return Math.round(amount * 252);
  if (p.startsWith("week")) return Math.round(amount * 52);
  if (p.startsWith("month")) return Math.round(amount * 12);
  return Math.round(amount);
}

// -------------------------------------------------------------------- text

/** Decode HTML-escaped HTML (Greenhouse returns "&lt;div&gt;...") then strip tags. */
export function htmlToText(html: string | null | undefined, max = DESC_MAX): string {
  if (!html) return "";
  let h = html.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  if (!/<[a-z][^>]*>/i.test(h) && /&lt;[a-z\/]/i.test(h)) h = h.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return stripHtml(h, max);
}

export function cleanText(s: unknown, max = 300): string {
  return typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function isoDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  let d: Date;
  if (typeof v === "number") d = new Date(v < 1e11 ? v * 1000 : v);
  else if (typeof v === "string") {
    // Feeds sometimes omit the timezone ("2026-11-25T11:26:35"); treat as UTC.
    d = new Date(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(v) ? v + "Z" : v);
  } else return null;
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function asString(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}
export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Only http(s) URLs survive; anything else (javascript:, data:) becomes null. */
export function safeHttpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- builder

export type JobInit = Partial<JobPosting> & Pick<JobPosting, "source" | "sourceId" | "title" | "company" | "url">;

/** Fill defaults and derive remote/relocation from text when the source did not say. */
export function makeJob(init: JobInit): JobPosting {
  const description = init.description ?? "";
  const location = init.location ?? "";
  const text = `${init.title}\n${description}`;
  return {
    source: init.source,
    sourceId: init.sourceId,
    title: cleanText(init.title, 300),
    company: cleanText(init.company, 200),
    location: cleanText(location, 300),
    remote: init.remote ?? detectRemote(location, init.title, description),
    relocation: init.relocation ?? detectRelocation(text),
    description,
    url: init.url,
    applyUrl: init.applyUrl ?? null,
    ats: init.ats ?? null,
    atsCompany: init.atsCompany ?? null,
    companyUrl: init.companyUrl ?? null,
    salaryMin: init.salaryMin ?? null,
    salaryMax: init.salaryMax ?? null,
    salaryCurrency: init.salaryCurrency ?? null,
    tags: (init.tags ?? []).map((t) => cleanText(t, 60)).filter(Boolean).slice(0, 30),
    postedAt: init.postedAt ?? null,
  };
}

// ---------------------------------------------------------- term matching

const GENERIC = new Set(["senior", "junior", "lead", "staff", "principal", "remote", "the", "and", "for", "with", "sr", "jr", "mid", "engineer", "developer"]);

/** True when no terms are given, or any term matches the title (significant tokens) or the text (whole phrase). */
export function matchesTerms(job: Pick<JobPosting, "title" | "description" | "tags">, terms: string[]): boolean {
  const ts = terms.map((t) => t.toLowerCase().trim()).filter(Boolean);
  if (!ts.length) return true;
  const title = job.title.toLowerCase();
  const hay = `${title}\n${job.tags.join(" ").toLowerCase()}\n${job.description.toLowerCase()}`;
  return ts.some((t) => {
    if (hay.includes(t)) return true;
    const toks = t.split(/[^a-z0-9+#.]+/).filter((x) => x.length >= 3 && !GENERIC.has(x));
    return toks.some((x) => title.includes(x));
  });
}

/** ATS board filter: keep only remote or relocation-friendly jobs (and matching search terms when given). */
export function keepAtsJob(job: JobPosting, terms: string[]): boolean {
  if (!(job.remote === true || job.relocation === true)) return false;
  return matchesTerms(job, terms);
}

export function capJobs(jobs: JobPosting[], max?: number): JobPosting[] {
  return max && max > 0 ? jobs.slice(0, max) : jobs;
}

