import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileFacts } from "../../src/types.js";
import type { ApplyInput, ApplyJob } from "../../src/apply/types.js";

export const FACTS: ProfileFacts = {
  full_name: "Jane Doe",
  first_name: "Jane",
  last_name: "Doe",
  email: "jane.doe@example.com",
  phone: "+1 555 0100",
  location: "Berlin, Germany",
  linkedin: "https://www.linkedin.com/in/jane-doe-example",
  github: "https://github.com/jane-doe-example",
  website: "https://jane-doe.example.com",
  portfolio: "https://jane-doe.example.com/work",
  current_company: "Example Corp",
  current_title: "Senior Software Engineer",
  years_experience: 8,
  work_authorization: { EU: "authorized - EU Blue Card", UK: "authorized", US: "needs sponsorship" },
  requires_sponsorship: true,
  willing_to_relocate: true,
  remote_ok: true,
  notice_period: "4 weeks",
  earliest_start: "2026-01-15",
  salary_expectation: "90,000 EUR per year",
  salary_expectation_usd_year: 100000,
  languages: ["English", "German"],
  pronouns: "she/her",
  how_did_you_hear: "LinkedIn",
  answers: { "security clearance": "No" },
  eeo_default: "Decline to self-identify",
};

export function tempEnv(): { dir: string; cv: string; shots: string } {
  const dir = mkdtempSync(join(tmpdir(), "jh-apply-test-"));
  process.env.JOB_HUNTER_DATA = join(dir, "data");
  process.env.JOB_HUNTER_TEST_LOOPBACK = "1"; // fixtures live on 127.0.0.1
  mkdirSync(process.env.JOB_HUNTER_DATA, { recursive: true });
  const cv = join(dir, "cv.pdf");
  writeFileSync(cv, "%PDF-1.4\n% dummy cv for tests\n");
  return { dir, cv, shots: join(dir, "shots") };
}

export function jobFor(ats: ApplyJob["ats"], applyUrl: string, id = 1): ApplyJob {
  return { id, title: "Senior Engineer", company: "Acme", url: applyUrl, applyUrl, ats, atsCompany: "acme", description: "Build things." };
}

export function inputFor(env: { cv: string; shots: string }, job: ApplyJob, over: Partial<ApplyInput> = {}): ApplyInput {
  return {
    job, facts: FACTS, cvPath: env.cv, coverLetter: "Dear team, I would love to work at Acme.",
    dryRun: false, screenshotDir: env.shots, browserChannel: "chrome", headless: true, timeoutMs: 8000, ...over,
  };
}
