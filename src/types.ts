// Shared domain types. Every module imports from here so slices stay consistent.

export type SourceId =
  | "remotive"
  | "remoteok"
  | "weworkremotely"
  | "arbeitnow"
  | "himalayas"
  | "jobicy"
  | "hn"
  | "relocateme"
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workable"
  | "smartrecruiters"
  | "manual";

export type AtsKind = "greenhouse" | "lever" | "ashby" | "workable" | "smartrecruiters" | "other";

/** A normalized job posting as returned by any source. */
export interface JobPosting {
  source: SourceId;
  /** Stable id inside the source (or the URL). */
  sourceId: string;
  title: string;
  company: string;
  /** Free-text location as published ("Remote - EU", "Berlin, Germany"). */
  location: string;
  remote: boolean | null;
  /** True when the post explicitly mentions relocation / visa sponsorship support. */
  relocation: boolean | null;
  /** Plain-text description (HTML stripped, truncated to ~20k chars). */
  description: string;
  /** Public URL of the posting (for humans). */
  url: string;
  /** Direct application URL if known (ATS form). */
  applyUrl: string | null;
  ats: AtsKind | null;
  /** Company website if the source exposes it (used for public careers-email discovery). */
  companyUrl?: string | null;
  /** ATS board token / company slug (e.g. greenhouse board "stripe"). */
  atsCompany: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  tags: string[];
  postedAt: string | null; // ISO
}

/** Structured profile derived from the CV (LLM) + founder overrides. */
export interface CandidateProfile {
  fullName: string;
  headline: string;
  titles: string[];          // past/current titles
  targetRoles: string[];     // roles to search for
  seniority: "junior" | "mid" | "senior" | "lead" | "principal" | "unknown";
  yearsExperience: number;
  skills: string[];          // normalized lowercase skills
  primarySkills: string[];   // top skills
  languages: { language: string; level: string }[];
  location: string;          // current city/country
  citizenship: string[];
  workAuthorization: string[]; // countries/regions where authorized without sponsorship
  needsVisaSponsorship: boolean | null;
  openToRelocation: boolean;
  openToRemote: boolean;
  education: string[];
  summary: string;
}

export interface Settings {
  paused: boolean;
  dryRun: boolean;
  targetRoles: string[];        // empty => derived from CV
  extraKeywords: string[];
  countriesInclude: string[];   // empty => all countries
  countriesExclude: string[];
  remote: boolean;
  relocation: boolean;
  scoreThreshold: number;       // default 70
  /** Salary floor: exclude jobs whose stated max pay is below this (USD/month). 0 = off. Unknown salary is allowed. */
  minMonthlyUsd: number;        // default 1500
  /** Skip part-time roles (title/location/tags or an explicit 'this is a part-time position'). */
  excludePartTime: boolean;
  /** Non-engineering roles to skip, matched on the job TITLE only (whole words). See match/titleFilter.ts. */
  excludeTitleKeywords: string[];
  /** claude -p models per tier. Opus is never used. fast: batch scoring, reply classification, form mapping. smart: letters, emails, CV review. */
  models: { fast: string; smart: string };
  /** Hard daily LLM token cap (input + output + cache writes + 10% of cache reads). After it: rules only. */
  llmDailyTokenBudget: number;
  /** Max NEW jobs per day that get an LLM score (top N by rule score, batched 10 per call). */
  llmJobsPerDay: number;
  /** Full LLM CV review at most every N days (rules run every day; CV/notes change forces a review). */
  cvReviewEveryDays: number;
  caps: {
    applicationsPerDay: number; // 25
    emailsPerDay: number;       // 12
    emailSpacingSeconds: number;// 180
    warmupStart: number;        // 5
    warmupStep: number;         // 2
    followUpAfterDays: number;  // 7
    llmScoringPerRun: number;   // max LLM refinements per run
    sameCompanyCooldownDays: number; // 60
  };
  blacklist: { companies: string[]; keywords: string[]; countries: string[] };
  sources: Partial<Record<SourceId, boolean>>;
  outreachEnabled: boolean;
  autoApplyEnabled: boolean;
  gmailAddress: string;
  telegramEnabled: boolean;
  dashboardPort: number;        // 4310
  browserChannel: "chrome" | "chromium";
  scheduleHour: number;         // 9
  scheduleMinute: number;       // 30
  /** Ask the founder (Telegram) for e-mailed security codes during apply (default on). No code: outreach instead. */
  verificationRelay?: boolean;
  /** Only apply to / e-mail about jobs posted within this many days (posted_at, else first_seen_at). */
  maxJobAgeDays?: number;
}

export interface LanguageFact { language: string; level?: string }
export interface EducationFact { degree?: string; field?: string; school?: string; year?: number | string }

/**
 * Founder-maintained truthful facts used to answer screening questions.
 * Any value that is the string "TODO" (or starts with "TODO") is an UNCONFIRMED field: it is treated
 * as missing by the answer engine and blocks loading (see factsTodos in config/facts.ts).
 */
export interface ProfileFacts {
  /** Extra founder rules for generated text (added to every writing prompt), e.g. which achievements may be claimed and how. */
  writing_rules?: string[];
  /** Regexes (case-insensitive) for claims that must never appear in generated text; matching sentences are removed. */
  forbidden_claims?: string[];
  full_name: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone?: string;
  /** Free-form "City, Country". Falls back for current_city / current_country. */
  location?: string;
  current_city?: string;
  current_country?: string;
  /** Citizenships, e.g. ["Azerbaijan"]. */
  citizenship?: string[];
  linkedin?: string;
  github?: string;
  website?: string;
  portfolio?: string;
  current_company?: string;
  current_title?: string;
  /** One or two true sentences about your strongest result, used in template emails (e.g. team size, users, impact). */
  pitch?: string;
  years_experience?: number;
  /** Per skill, total years: { typescript: 6, react: 5 }. Aliases (react.js, node, ts) are understood. */
  skill_years?: Record<string, number>;
  /** Keys: EU, UK, US, CA, other (or a country name). Value is free text, e.g. "needs sponsorship". */
  work_authorization?: Record<string, string>;
  requires_sponsorship?: boolean;
  willing_to_relocate?: boolean;
  /** Where you would relocate to (countries/regions). Empty/omitted = anywhere when willing_to_relocate. */
  relocation_regions?: string[];
  relocation_assistance_needed?: boolean;
  /** Free-text answer for "relocation assistance?" fields, e.g. "Would appreciate it, but not required". */
  relocation_assistance_note?: string;
  remote_ok?: boolean;
  /** e.g. "UTC+4, overlaps 09:00-17:00 CET". */
  remote_timezone_overlap?: string;
  notice_period?: string;
  earliest_start?: string;
  /** Legacy single values (still used when no region/currency-specific value applies). */
  salary_expectation?: string;
  salary_expectation_usd_year?: number;
  salary_expectations?: {
    remote_monthly_usd?: number | string;
    eu_annual_eur?: number | string;
    uk_annual_gbp?: number | string;
    us_annual_usd?: number | string;
    other?: string;
  };
  /** "full-time", "contract", "B2B", ... */
  employment_types?: string[];
  languages?: Array<string | LanguageFact>;
  /** Highest first. */
  education?: Array<string | EducationFact>;
  pronouns?: string;
  /** Free text, or "auto": "Company careers page" for ATS-board postings, else "Job board". */
  how_did_you_hear?: string;
  /** Who referred you (name), or null when nobody did. */
  referral?: string | null;
  /** Company names you have previously been employed by. */
  previously_employed_at?: string[];
  over_18?: boolean;
  background_check_ok?: boolean;
  /** e.g. "none". */
  security_clearance?: string;
  /** Salary answer strategy by job type; see apply/marketSalary.ts for the onsite table. */
  salary_strategy?: {
    /** Free text for remote jobs, e.g. "USD 3,500 to 4,500 per month". */
    remote_text?: string;
    remote_monthly_usd?: number;
    remote_annual_usd?: number;
    /** Onsite / relocation without a posted range: market average x this (default 1.5). */
    onsite_multiplier?: number;
    /** ...but never below this many USD per year (default 54000), converted to local currency. */
    onsite_floor_usd_year?: number;
  };
  /** Maximum travel you accept, percent of time (0 = none). */
  travel_max_percent?: number;
  /** Extra Q&A the founder approves: lowercased question fragment -> answer. */
  answers?: Record<string, string>;
  /** EEO / demographic: default "Decline to self-identify". */
  eeo_default?: string;
  /** Per-question demographic answers; omitted ones fall back to eeo_default. */
  eeo?: { gender?: string; race?: string; veteran?: string; disability?: string };
  consent_policy?: {
    /** Tick privacy / data-processing-for-this-application boxes (default true). */
    privacy_data_processing?: boolean;
    /** Always treated as false: marketing opt-ins are never ticked. */
    marketing?: boolean;
    /** Always "founder": arbitration / waivers are never accepted automatically. */
    arbitration?: "founder" | "accept";
    /** "accept" ticks "I acknowledge / agree to the terms (of service/use)" boxes. Default founder. */
    terms_acknowledgement?: "founder" | "accept";
    /** "yes" lets "I certify the information is accurate" boxes be ticked; otherwise founder decides. */
    certify_truthful?: "founder" | "yes";
  };
}

export type ApplicationStatus =
  | "queued"
  | "dry_run"
  | "submitted"
  /** Submit was clicked but no confirmation seen: counts as submitted, never retried, founder checks. */
  | "unconfirmed"
  | "needs_founder"
  | "failed"
  | "skipped"
  | "replied"
  | "interview"
  | "rejected"
  | "offer";

export type ReplyClass = "interview" | "rejection" | "auto_ack" | "question" | "other";

export interface CvIssue {
  severity: "high" | "medium" | "low";
  category:
    | "ats_parse"
    | "keywords"
    | "metrics"
    | "formatting"
    | "length"
    | "contact"
    | "gaps"
    | "other";
  message: string;
  evidence?: string;
  suggestion: string;
}

export interface CvReport {
  cvVersionId: number;
  score: number; // 0-100 overall health
  issues: CvIssue[];
  missingKeywords: { keyword: string; demandPct: number }[];
  feedbackInsights: string[];
  /** Facts in the founder's private notes (data/cv/context.md) that the CV does not show. */
  contextGaps?: { item: string; evidence: string; suggestion: string }[];
  generatedAt: string;
}
