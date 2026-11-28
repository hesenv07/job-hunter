import { log } from "../core/log.js";
import { applyToAshby } from "./ashby.js";
import { applyToGreenhouse } from "./greenhouse.js";
import { applyToLever } from "./lever.js";
import type { ApplyInput, ApplyJob, ApplyResult } from "./types.js";
import { resolveFormUrl } from "./urls.js";
import { applyToWorkable } from "./workable.js";

export { resolveFormUrl } from "./urls.js";
export type { ApplyInput, ApplyJob, ApplyResult, ApplyStatus } from "./types.js";

const SUPPORTED = new Set(["greenhouse", "lever", "ashby", "workable"]);

/** True when we have an adapter for this job's ATS and a resolvable form URL. */
export function canAutoApply(job: ApplyJob): boolean {
  return !!job.ats && SUPPORTED.has(job.ats) && resolveFormUrl(job) !== null;
}

/** Fill (and, unless dryRun, submit) the ATS application form. Never throws; failures become results. */
export async function applyToJob(input: ApplyInput): Promise<ApplyResult> {
  const { job } = input;
  const formUrl = resolveFormUrl(job);
  const base = { screenshots: [], answers: {}, unanswered: [], formUrl: formUrl ?? job.applyUrl ?? job.url };
  if (!job.ats || !SUPPORTED.has(job.ats)) {
    return { ...base, status: "needs_founder", reason: `no auto-apply adapter for ats "${job.ats ?? "unknown"}"` };
  }
  if (!formUrl) return { ...base, status: "needs_founder", reason: "could not derive the application form URL" };
  try {
    switch (job.ats) {
      case "greenhouse": return await applyToGreenhouse(input, formUrl);
      case "lever": return await applyToLever(input, formUrl);
      case "ashby": return await applyToAshby(input, formUrl);
      case "workable": return await applyToWorkable(input, formUrl);
    }
  } catch (e) {
    log.error("apply: adapter crashed", { job: job.id, err: String((e as Error)?.message ?? e).slice(0, 200) });
    return { ...base, status: "failed", reason: "adapter error" };
  }
  return { ...base, status: "needs_founder", reason: "unsupported ats" };
}
