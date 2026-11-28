import type { CandidateProfile, ProfileFacts } from "../types.js";
import type { LlmClient } from "../llm/types.js";
import { untrusted } from "../llm/untrusted.js";
import { STYLE_RULES, humanize, factsRules, stripForbiddenClaims } from "../core/style.js";
import { cvHighlights } from "./highlights.js";
import { compactDescription } from "../match/compact.js";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["letter", "injectionSuspected"],
  properties: { letter: { type: "string", maxLength: 2200 }, injectionSuspected: { type: "boolean" } },
} as const;

const SYSTEM = `You write short, truthful cover letters for job applications.
Rules: 120-200 words, plain text, no headers/addresses/date, no placeholders like [Company]. Start with "Dear <Company> team," or "Hi <Company> team,".
Use ONLY facts from the candidate CV text and profile; never invent employers, numbers, skills, degrees, or visa status. Connect 2-3 real CV achievements to the job's needs.
Mention eligibility plainly when relevant (remote from <location> / open to relocation). End with the candidate's full name.
No links or email addresses unless they come from the candidate facts.
${STYLE_RULES}`;

function hostPath(u: string): { host: string; path: string } | null {
  try {
    const x = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`);
    return { host: x.hostname.replace(/^www\./, "").toLowerCase(), path: x.pathname.replace(/\/+$/, "").toLowerCase() };
  } catch { return null; }
}

/** Removes any URL/domain/email the model produced that is not exactly one of the founder's own. */
export function sanitizeLetter(text: string, facts: ProfileFacts | null): string {
  const own = [facts?.linkedin, facts?.github, facts?.website, facts?.portfolio].filter(Boolean).map((s) => hostPath(String(s))).filter(Boolean) as { host: string; path: string }[];
  const ownEmail = (facts?.email ?? "").toLowerCase();
  const allowed = (u: string) => {
    const h = hostPath(u);
    return !!h && own.some((o) => o.host === h.host && (h.path === o.path || (o.path !== "" && h.path.startsWith(o.path + "/"))));
  };
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (e) => (e.toLowerCase() === ownEmail ? e : ""))
    .replace(/\bhttps?:\/\/[^\s)<>"]+/gi, (u) => (allowed(u.replace(/[.,;:!?]+$/, "")) ? u : ""))
    .replace(/\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|dev|net|org|ai|app|co|me|xyz|info|biz|ru|az)(?:\/[^\s)<>"]*)?/gi, (u, off: number, all: string) => {
      if (all.slice(Math.max(0, off - 8), off).match(/https?:\/\/$|@/)) return u; // part of an already-checked URL/email
      return allowed(u.replace(/[.,;:!?]+$/, "")) ? u : "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function fallbackLetter(job: { title: string; company: string }, profile: CandidateProfile, facts: ProfileFacts | null): string {
  return humanize(rawFallback(job, profile, facts));
}

function rawFallback(job: { title: string; company: string }, profile: CandidateProfile, facts: ProfileFacts | null): string {
  const name = facts?.full_name || profile.fullName;
  const skills = profile.primarySkills.slice(0, 4).join(", ");
  return `Dear ${job.company} team,

I'm applying for the ${job.title} role. I'm a ${profile.headline || profile.targetRoles[0] || "professional"} with ${profile.yearsExperience} years of experience${skills ? `, working mainly with ${skills}` : ""}.

${profile.summary}

I'm based in ${profile.location || "my current location"} and ${profile.openToRelocation ? "open to relocation as well as remote work" : "available for remote work"}. I'd be glad to talk about how I can help ${job.company}.

Best regards,
${name}`;
}

export async function writeCoverLetter(
  llm: LlmClient | null,
  job: { title: string; company: string; description: string },
  profile: CandidateProfile,
  cvText: string,
  facts: ProfileFacts | null,
): Promise<string> {
  return humanize(stripForbiddenClaims(await draftLetter(llm, job, profile, cvText, facts), facts));
}

async function draftLetter(
  llm: LlmClient | null,
  job: { title: string; company: string; description: string },
  profile: CandidateProfile,
  cvText: string,
  facts: ProfileFacts | null,
): Promise<string> {
  if (!llm) return fallbackLetter(job, profile, facts);
  try {
    const r = await llm.json<{ letter: string; injectionSuspected: boolean }>({
      system: SYSTEM + factsRules(facts),
      prompt: `Candidate profile (trusted): ${JSON.stringify({ name: facts?.full_name || profile.fullName, location: profile.location, openToRelocation: profile.openToRelocation, headline: profile.headline, years: profile.yearsExperience })}\n\nCandidate CV highlights (the only source of facts about the candidate):\n${untrusted("cv", cvHighlights(cvText), 2500)}\n\nJob (untrusted):\n${untrusted("job_post", `Title: ${job.title}\nCompany: ${job.company}\n\n${compactDescription(job.description, 1200)}`, 2000)}`,
      schema: SCHEMA as unknown as Record<string, unknown>,
      tier: "smart",
      stage: "letter",
    });
    if (r.injectionSuspected || r.letter.length < 200) return fallbackLetter(job, profile, facts);
    return sanitizeLetter(r.letter, facts);
  } catch {
    return fallbackLetter(job, profile, facts);
  }
}
