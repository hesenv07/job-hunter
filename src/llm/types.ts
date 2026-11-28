/** Provider-agnostic LLM interface. Today: Claude Max via `claude -p`. Later: API key. */
export interface LlmRequest {
  /** Fixed, trusted instructions. Never contains scraped content. */
  system: string;
  /** User turn. Any untrusted content MUST be wrapped with `untrusted()` from ./untrusted.ts. */
  prompt: string;
  /** JSON Schema the answer must satisfy. */
  schema: Record<string, unknown>;
  /** "fast" for bulk scoring/classification, "smart" for CV analysis / letters. */
  tier?: "fast" | "smart";
  /** Pipeline stage for token accounting (scoring, letter, email, reply, form_map, profile, cv_review, cv_gaps). */
  stage?: string;
  timeoutMs?: number;
}

export interface LlmClient {
  readonly name: string;
  json<T>(req: LlmRequest): Promise<T>;
}

export class LlmError extends Error {}
/** Thrown when today's token budget is spent: callers fall back to rules-only behaviour. */
export class BudgetExceededError extends LlmError {
  constructor(public used: number, public cap: number) { super(`daily LLM token budget reached (${used}/${cap})`); }
}
