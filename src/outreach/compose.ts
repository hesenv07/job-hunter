import type { LlmClient } from "../llm/types.js";
import { STYLE_RULES, humanize, factsRules, stripForbiddenClaims } from "../core/style.js";
import { compactDescription } from "../match/compact.js";
import { DATA_RULES, untrusted } from "../llm/untrusted.js";
import type { CandidateProfile, ProfileFacts } from "../types.js";

/** Founder: no opt-out boilerplate in emails (reads as automated). Kept only so it is stripped if the model writes it. */
export const OPT_OUT_LINE = "If this isn't relevant, just reply 'no' and I won't contact you again.";
const MAX_WORDS = 140;
const MAX_FOLLOWUP_WORDS = 70;

export interface ComposeInput {
  profile: CandidateProfile;
  facts: ProfileFacts;
  company: string;
  job?: { title: string; description?: string; url?: string } | null;
}
export interface Letter { subject: string; body: string; usedFallback: boolean }

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "body"],
  properties: {
    subject: { type: "string", maxLength: 90 },
    body: { type: "string", maxLength: 1400 },
  },
} as const;

const wordCount = (s: string) => (s.trim().match(/\S+/g) ?? []).length;

/** Technology terms we refuse to see in a letter unless they are in the candidate's own skills. */
const TECH_TERMS = [
  "python", "java", "javascript", "typescript", "golang", "rust", "kotlin", "swift", "scala", "ruby", "php", "c++", "c#", "react", "angular", "vue", "node.js", "nodejs",
  "django", "flask", "spring", "kubernetes", "docker", "terraform", "aws", "azure", "gcp", "kafka", "spark", "hadoop", "airflow", "snowflake", "dbt", "postgres", "postgresql",
  "mysql", "mongodb", "redis", "elasticsearch", "graphql", "pytorch", "tensorflow", "llm", "machine learning", "sql", "tableau", "power bi", "salesforce", "sap", "oracle",
  "flutter", "android", "ios", "unity", "blockchain", "solidity", "devops", "ci/cd",
];

function allowedUrls(facts: ProfileFacts): string[] {
  return [facts.linkedin, facts.github, facts.website, facts.portfolio].filter((x): x is string => !!x);
}
const normUrl = (u: string) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/.,;:!)]+$/, "");

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>")]+|\b[a-z0-9-]+\.(?:com|io|dev|net|org|ai|co|app|me|xyz|az)(?:\/[^\s<>")]*)?(?=[\s.,;:!)]|$)/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

/** Returns a reason string when the LLM text is unacceptable, else null. */
export function checkLetterText(text: string, input: ComposeInput, maxWords: number): string | null {
  if (wordCount(text) > maxWords) return "too_long";
  const okEmails = new Set([input.facts.email.toLowerCase()]);
  for (const m of text.match(EMAIL_RE) ?? []) if (!okEmails.has(m.toLowerCase())) return "foreign_email";
  const withoutEmails = text.replace(EMAIL_RE, " ");
  const okUrls = allowedUrls(input.facts).map(normUrl);
  for (const m of withoutEmails.match(URL_RE) ?? []) {
    const n = normUrl(m);
    if (!okUrls.some((u) => n === u || n.startsWith(u + "/") || u.startsWith(n + "/"))) return "foreign_url";
  }
  const own = new Set([
    ...input.profile.skills, ...input.profile.primarySkills, ...input.profile.titles, ...input.profile.targetRoles,
    input.profile.headline, input.facts.current_title ?? "",
  ].map((s) => s.toLowerCase()));
  const hay = ` ${text.toLowerCase().replace(/[^a-z0-9+#./ ]+/g, " ")} `;
  for (const t of TECH_TERMS) {
    const re = new RegExp(`(^|[^a-z0-9+#])${t.replace(/[.+#/]/g, "\\$&")}($|[^a-z0-9+#])`, "i");
    if (re.test(hay) && ![...own].some((s) => s.includes(t))) return `unsupported_skill:${t}`;
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) return "control_chars";
  return null;
}

export function signature(facts: ProfileFacts): string {
  const links = [facts.linkedin, facts.github, facts.website ?? facts.portfolio].filter((x): x is string => !!x);
  return ["Best regards,", facts.full_name, ...links].join("\n");
}

function cleanBody(raw: string): string {
  return raw
    .replace(/\r/g, "")
    .replace(/\n+\s*(best|kind|warm)?\s*(regards|wishes|sincerely|cheers)[,!]?[\s\S]*$/i, "")
    .replace(new RegExp(OPT_OUT_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "")
    .trim();
}

const cleanSubject = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);

/** Signature is ALWAYS appended by code, never by the LLM. No opt-out boilerplate. */
export function assemble(body: string, facts: ProfileFacts): string {
  // the model sometimes signs off itself: drop trailing sign-off / name lines (code adds the signature)
  const name = (facts.full_name ?? "").trim().toLowerCase();
  const lines = body.trimEnd().split("\n");
  while (lines.length > 1) {
    const last = lines[lines.length - 1].trim().toLowerCase().replace(/[,.!]+$/, "");
    if (last === "" || last === name || /^(best( regards)?|kind regards|regards|thanks|thank you|cheers|sincerely)$/.test(last)) lines.pop();
    else break;
  }
  return `${lines.join("\n")}\n\n${signature(facts)}`;
}

const TECH_CASE: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", react: "React", "next.js": "Next.js", nextjs: "Next.js", "node.js": "Node.js", nodejs: "Node.js",
  nestjs: "NestJS", angular: "Angular", vue: "Vue", python: "Python", java: "Java", postgresql: "PostgreSQL", postgres: "PostgreSQL", redis: "Redis",
  kafka: "Kafka", docker: "Docker", kubernetes: "Kubernetes", aws: "AWS", graphql: "GraphQL", fastapi: "FastAPI", django: "Django", langchain: "LangChain",
};
const techCase = (s: string) => TECH_CASE[s.toLowerCase()] ?? s;
const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");

function fallbackInitial(input: ComposeInput): { subject: string; body: string } {
  const role = input.job?.title;
  const who = input.facts.current_title || input.profile.headline || "software engineer";
  const yrs = input.facts.years_experience ?? input.profile.yearsExperience;
  const skills = andList(input.profile.primarySkills.slice(0, 4).map(techCase));
  const intro = role ? `I saw the ${role} role and wanted to reach out directly.` : "I wanted to reach out directly about engineering roles on your team.";
  const me = input.facts.pitch?.trim()
    || `I'm ${article(who)} ${who}${yrs ? ` with ${yrs}+ years of experience` : ""}${skills ? `, mostly working with ${skills}` : ""}.`;
  const body = [`Hi ${input.company} team,`, `${intro} ${me}`, "I've attached my CV. Happy to talk if it looks like a fit."].join("\n\n");
  return { subject: role ? `${role} role` : `Engineering roles at ${input.company}`, body };
}

function candidateBlock(input: ComposeInput): string {
  const p = input.profile;
  return JSON.stringify({
    name: input.facts.full_name,
    headline: p.headline,
    currentTitle: input.facts.current_title ?? null,
    yearsExperience: input.facts.years_experience ?? p.yearsExperience,
    primarySkills: p.primarySkills,
    skills: p.skills.slice(0, 40),
    summary: p.summary,
  });
}

const SYSTEM_INITIAL = `You write a short, honest cold email from a job seeker to a company's public hiring mailbox.
Rules:
- Plain text, max ${MAX_WORDS - 20} words, no greeting longer than "Hello <Company> team,", no subject inside the body.
- Use ONLY facts from the candidate JSON. Never invent employers, numbers, skills or achievements. Mention only skills that appear in the candidate JSON.
- Personalise lightly to the company and role (one concrete, truthful link between role needs and candidate skills).
- No links, no email addresses, no phone numbers, no signature, no "Best regards", no opt-out or "reply no" line.
- Mention that the CV is attached.
${STYLE_RULES}
${DATA_RULES}
Return JSON {subject, body}.`;

const SYSTEM_FOLLOWUP = `You write a very short, polite follow-up (one week later) to an earlier cold email that got no reply.
Rules: plain text, max ${MAX_FOLLOWUP_WORDS - 15} words, reference the earlier email, restate interest once, no pressure, no new claims, no links, no emails, no signature, no opt-out or "reply no" line.
${STYLE_RULES}
${DATA_RULES}
Return JSON {subject, body}.`;

async function generate(
  llm: LlmClient,
  system: string,
  prompt: string,
  input: ComposeInput,
  maxWords: number,
): Promise<{ subject: string; body: string } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await llm.json<{ subject?: unknown; body?: unknown }>({
        system,
        prompt: attempt === 0 ? prompt : `${prompt}\n\nThe previous attempt was rejected by validation. Keep it shorter, with no links, emails or unlisted skills.`,
        schema: SCHEMA as unknown as Record<string, unknown>,
        tier: "smart",
        stage: "email",
      });
      if (typeof r?.subject !== "string" || typeof r?.body !== "string") continue;
      const body = cleanBody(r.body);
      const subject = cleanSubject(r.subject);
      if (!body || !subject) continue;
      if (checkLetterText(`${subject}\n${body}`, input, maxWords) === null) return { subject, body };
    } catch {
      /* try again / fall back */
    }
  }
  return null;
}

export async function composeOutreach(llm: LlmClient, input: ComposeInput): Promise<Letter> {
  const prompt = [
    `Candidate (trusted facts):\n${candidateBlock(input)}`,
    `Company: ${input.company.replace(/[\r\n]+/g, " ").slice(0, 100)}`,
    input.job ? `Role: ${input.job.title.replace(/[\r\n]+/g, " ").slice(0, 150)}\n${untrusted("job_description", compactDescription(input.job.description ?? "", 1200), 2000)}` : "No specific role: general introduction.",
  ].join("\n\n");
  const g = await generate(llm, SYSTEM_INITIAL + factsRules(input.facts), prompt, input, MAX_WORDS);
  const base = g ?? fallbackInitial(input);
  return { subject: humanize(stripForbiddenClaims(cleanSubject(base.subject), input.facts)), body: assemble(humanize(stripForbiddenClaims(base.body, input.facts)), input.facts), usedFallback: !g };
}

const SYSTEM_APP_FOLLOWUP = `You write a very short, polite note from a candidate to a company's recruiter or hiring mailbox.
The candidate already applied for the role through the company's careers site and has not heard back.
Rules: plain text, max ${MAX_FOLLOWUP_WORDS - 15} words, say they applied through the careers site, restate interest once, mention the CV is attached, no pressure, no new claims, no links, no emails, no signature, no opt-out or "reply no" line.
${STYLE_RULES}
${DATA_RULES}
Return JSON {subject, body}.`;

export interface AppFollowUpInput extends ComposeInput { appliedAt: string }

/** Follow-up about an ATS application already submitted (sent to a stored hiring contact). */
export async function composeApplicationFollowUp(llm: LlmClient, input: AppFollowUpInput): Promise<Letter> {
  const role = input.job?.title.replace(/[\r\n]+/g, " ").slice(0, 150);
  const prompt = [
    `Candidate (trusted facts):\n${candidateBlock(input)}`,
    `Company: ${input.company.replace(/[\r\n]+/g, " ").slice(0, 100)}`,
    role ? `Role applied for: ${role}` : "Role: (not specified)",
    `Applied on: ${input.appliedAt.slice(0, 10)}`,
  ].join("\n\n");
  const g = await generate(llm, SYSTEM_APP_FOLLOWUP + factsRules(input.facts), prompt, input, MAX_FOLLOWUP_WORDS);
  const fallbackBody = `Hello ${input.company} team,\n\nI applied${role ? ` for the ${role} role` : ""} through your careers site on ${input.appliedAt.slice(0, 10)} and wanted to say I'm still very interested. My CV is attached in case it helps.`;
  const subject = role ? `Application for ${role}` : `My application to ${input.company}`;
  return { subject: humanize(cleanSubject(subject)), body: assemble(humanize(stripForbiddenClaims(g?.body ?? fallbackBody, input.facts)), input.facts), usedFallback: !g };
}

export interface FollowUpInput extends ComposeInput {
  original: { subject: string; body: string };
}

export async function composeFollowUp(llm: LlmClient, input: FollowUpInput): Promise<Letter> {
  const prompt = [
    `Candidate (trusted facts):\n${candidateBlock(input)}`,
    `Company: ${input.company.replace(/[\r\n]+/g, " ").slice(0, 100)}`,
    input.job ? `Role: ${input.job.title.replace(/[\r\n]+/g, " ").slice(0, 150)}` : "No specific role.",
    `Earlier email subject: ${input.original.subject.slice(0, 120)}`,
  ].join("\n\n");
  const g = await generate(llm, SYSTEM_FOLLOWUP + factsRules(input.facts), prompt, input, MAX_FOLLOWUP_WORDS);
  const fallbackBody = `Hello ${input.company} team,\n\nJust a brief follow-up on my earlier email${input.job ? ` about the ${input.job.title} role` : ""}. I'm still interested and happy to share anything else that helps.`;
  const body = g?.body ?? fallbackBody;
  const orig = input.original.subject.replace(/^(re:\s*)+/i, "");
  return { subject: humanize(cleanSubject(`Re: ${orig}`)), body: assemble(humanize(stripForbiddenClaims(body, input.facts)), input.facts), usedFallback: !g };
}
