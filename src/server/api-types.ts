// Dashboard API contract shared by the server (src/server) and the web UI (web/).
// All endpoints are under /api, JSON, served on 127.0.0.1 only.
// Mutating requests (POST/PUT) MUST send header `X-Job-Hunter: 1` (CSRF guard).
import type { CandidateProfile, CvReport, Settings, ApplicationStatus } from "../types.js";

export interface RunSummary {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  dryRun: boolean;
  status: "running" | "ok" | "error" | "killed" | "paused";
  stats: {
    found?: number;
    newJobs?: number;
    scored?: number;
    aboveThreshold?: number;
    applied?: number;
    dryRunApplied?: number;
    needsFounder?: number;
    emailsSent?: number;
    replies?: number;
    perSource?: Record<string, { count: number; ms: number; error?: string }>;
  };
  error: string | null;
}

/** GET /api/overview */
export interface Overview {
  halted: { halted: boolean; reason: string | null };
  dryRun: boolean;
  paused: boolean;
  setup: { cv: boolean; facts: boolean; gmail: boolean; telegram: boolean; claude: boolean };
  lastRun: RunSummary | null;
  runningNow: boolean;
  today: { found: number; applied: number; needsFounder: number; emailsSent: number; replies: number; interviews: number };
  totals: { jobs: number; applications: number; emails: number; replies: number; interviews: number; replyRate: number };
  nextRunAt: string | null;
}

export interface JobRow {
  id: number;
  title: string;
  company: string;
  location: string;
  remote: boolean | null;
  relocation: boolean | null;
  source: string;
  url: string;
  applyUrl: string | null;
  ats: string | null;
  score: number | null;
  scoreReasons: string[];
  status: string;
  salary: string | null;
  firstSeenAt: string;
}
/** GET /api/jobs?status=&minScore=&q=&source=&limit=50&offset=0  -> Paged<JobRow> */
export interface Paged<T> { items: T[]; total: number }

export interface ApplicationRow {
  id: number;
  jobId: number | null;
  title: string;
  company: string;
  location: string;
  method: "ats" | "email";
  status: ApplicationStatus;
  dryRun: boolean;
  needsReason: string | null;
  url: string | null;
  applyUrl: string | null;
  score: number | null;
  coverLetter: string | null;
  screenshots: string[]; // file names, load via GET /api/screenshots/:name
  createdAt: string;
  submittedAt: string | null;
  outcome: string | null;
}
/** GET /api/applications?status=  -> Paged<ApplicationRow>  (status=needs_founder for the founder queue) */

export interface OutreachRow {
  id: number;
  company: string;
  toEmail: string;
  emailSourceUrl: string;
  subject: string;
  body: string;
  kind: "initial" | "followup";
  status: string;
  dryRun: boolean;
  sentAt: string | null;
  createdAt: string;
}
/** GET /api/outreach -> Paged<OutreachRow> */

export interface ReplyRow {
  id: number;
  fromAddr: string;
  subject: string;
  receivedAt: string;
  classification: string | null;
  summary: string | null;
  company: string | null;
  applicationId: number | null;
  outreachId: number | null;
}
/** GET /api/replies -> Paged<ReplyRow> */

export interface FeedbackBucket { key: string; sent: number; replies: number; interviews: number; rate: number }
/** GET /api/cv */
export interface CvView {
  versions: { id: number; filename: string; createdAt: string; active: boolean }[];
  profile: CandidateProfile | null;
  report: CvReport | null;
  feedback: {
    byCvVersion: FeedbackBucket[];
    byRole: FeedbackBucket[];
    bySource: FeedbackBucket[];
    byCountry: FeedbackBucket[];
    byKeyword: FeedbackBucket[];
  };
}

/** GET /api/settings -> Settings ; PUT /api/settings (partial Settings) -> Settings */
export type { Settings };

/** POST /api/kill {on: boolean} -> {halted, reason} */
/** POST /api/run {dryRun: boolean} -> {started: boolean, reason?: string} (runs in background) */
/** GET /api/runs?limit=20 -> RunSummary[] */
export interface AuditRow { id: number; ts: string; action: string; target: string | null; dryRun: boolean; detail: Record<string, unknown> }
/** GET /api/audit?limit=200 -> AuditRow[] */
/** GET /api/summary/today -> {text: string, html: string} (Azerbaijani) */
export interface ManualLink { id: number; url: string; note: string | null; createdAt: string }
/** GET /api/manual-links -> ManualLink[] ; POST /api/manual-links {url, note} -> ManualLink */
/** POST /api/applications/:id/mark {status: "submitted"|"skipped"|"interview"|"rejected"|"offer"} -> ApplicationRow */
/** POST /api/cv/analyze -> {started: boolean} re-runs CV analysis in background */
