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
}

/** Founder-maintained truthful facts used to answer screening questions. */
export interface ProfileFacts {
  full_name: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  github?: string;
  website?: string;
  portfolio?: string;
  current_company?: string;
  current_title?: string;
  years_experience?: number;
  work_authorization?: Record<string, string>; // e.g. { "EU": "needs sponsorship", "US": "needs sponsorship" }
  requires_sponsorship?: boolean;
  willing_to_relocate?: boolean;
  remote_ok?: boolean;
  notice_period?: string;
  earliest_start?: string;
  salary_expectation?: string;
  salary_expectation_usd_year?: number;
  languages?: string[];
  pronouns?: string;
  how_did_you_hear?: string;
  /** Extra Q&A the founder approves: lowercased question fragment -> answer. */
  answers?: Record<string, string>;
  /** EEO / demographic: default "Decline to self-identify". */
  eeo_default?: string;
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
  generatedAt: string;
}
