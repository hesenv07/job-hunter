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
}
