import type { AtsKind, ProfileFacts } from "../types.js";
import type { LlmClient } from "../llm/types.js";

export interface ApplyJob {
  id: number;
  title: string;
  company: string;
  url: string;
  applyUrl: string | null;
  ats: AtsKind | null;
  atsCompany: string | null;
  description: string;
  /** Optional job facts used by the salary strategy and how-did-you-hear answers. Annual figures as stored on jobs. */
  location?: string;
  remote?: boolean | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  /** Source id of the posting (greenhouse, lever, remotive, hn, ...). */
  source?: string;
}

export interface ApplyInput {
  job: ApplyJob;
  facts: ProfileFacts;
  cvPath: string;
  coverLetter: string;
  dryRun: boolean;
  screenshotDir: string;
  browserChannel: "chrome" | "chromium";
  /** Only used to MAP an unmatched question to an existing fact key. Never produces answer text. */
  llm?: LlmClient;
  headless?: boolean;
  timeoutMs?: number;
  /** Per-action (fill/click) timeout cap, default 5s. */
  actionTimeoutMs?: number;
  /** Whole-application time budget, default 3 minutes. */
  budgetMs?: number;
  /** Lazily writes the cover letter, only called when a required field needs it (token budget). */
  coverLetterProvider?: () => Promise<string>;
  /** Answers required questions rules could not (essays, choices, short values), grounded in CV + facts + job. */
  openAnswerer?: (items: import("./answerer.js").OpenItem[]) => Promise<(import("./questions.js").Answer | null)[]>;
  /** Optional human relay for e-mailed security codes (setting verificationRelay). Never reads the mailbox. */
  verificationRelay?: (job: { company: string; title: string }) => Promise<string | null>;
  /** Persistent cache for LLM question mappings. */
  mapCache?: import("./questions.js").MapCache;
}

/**
 * "unconfirmed": the submit button WAS clicked but no confirmation was detected. The application may or
 * may not have been sent: callers must treat it like submitted for dedupe/caps and never retry automatically.
 */
export type ApplyStatus = "submitted" | "unconfirmed" | "dry_run" | "needs_founder" | "failed";

export interface ApplyResult {
  status: ApplyStatus;
  reason?: string;
  screenshots: string[];
  /** question label -> value that was entered (for the founder's audit trail). */
  answers: Record<string, string>;
  /** required questions we could not answer truthfully from ProfileFacts. */
  unanswered: string[];
  confirmationText?: string;
  formUrl: string;
  /** Status + start of the ATS's response to the submit request (diagnostics). */
  submitResponse?: string;
  /** E-mail addresses printed on the ATS page (contacts store). */
  pageEmails?: string[];
  /** The cover letter text actually available/used (may be empty when no field needed one). */
  coverLetterUsed?: string;
}
