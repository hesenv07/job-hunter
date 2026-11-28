import type { JobPosting, SourceId } from "../types.js";
import type { DB } from "../db/index.js";
import type { Http } from "./http.js";

export interface SourceContext {
  http: Http;
  db?: DB;
  /** Role/keyword hints (lowercase-insensitive). Empty => no keyword filtering. */
  searchTerms: string[];
  /** Hard cap on postings returned by one source. */
  maxPerSource?: number;
  /** Shared across ATS sources in one run so total board fetches stay bounded. */
  boardBudget?: { remaining: number };
  /** Override: how many pages/requests an aggregator may use (default per source). */
  maxPages?: number;
}

export interface JobSource {
  id: SourceId;
  fetch(ctx: SourceContext): Promise<JobPosting[]>;
}
