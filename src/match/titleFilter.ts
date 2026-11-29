// Founder rule: only engineering roles. Non-engineering roles are excluded by their TITLE (never the
// description, which mentions "sales", "support", "product managers" in almost every engineering post).

/** Defaults for settings.excludeTitleKeywords (whole-word, case-insensitive). */
export const DEFAULT_EXCLUDE_TITLE_KEYWORDS = [
  "technical writer", "writer", "program manager", "project manager", "product manager", "product owner", "scrum master",
  "recruiter", "recruiting", "talent", "sales", "account executive", "account manager", "customer success", "support",
  "marketing", "designer", "instructional", "content", "community", "analyst", "consultant",
];

/**
 * Keywords that only exclude when the title has no engineering word: "Design Engineer", "Analytics Engineer",
 * "Consultant Software Architect" stay. Every other keyword excludes even next to "engineer"
 * ("Sales Engineer", "Support Engineer" are not engineering roles for this search).
 */
const SOFT = new Set(["designer", "instructional", "content", "community", "analyst", "consultant"]);

const ENGINEERING = /\b(engineer(s|ing)?|developer|architect(ure)?|programmer|swe|sre|devops|cto|tech(nical)? lead|software|ml|ai|machine learning|llm|full[- ]?stack|front[- ]?end|back[- ]?end|platform|infrastructure)\b/i;
const EXEC = /\b(vp|svp|evp|vice president|director|head|chief)\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The role part of a title: "Software Engineer, Support Tools - Remote" -> "Software Engineer". */
function roleHead(title: string): string {
  return title.split(/\s[-–—|]\s|,|:|\(|\//)[0] ?? title;
}

/**
 * The reason a title is excluded, or null when it is an engineering role (or not covered by the list).
 * Keywords are matched in the role part of the title only, so "Software Engineer, Customer Support Tools"
 * stays while "Customer Support Specialist" is excluded. VP / Director / Head / Chief titles are excluded
 * unless they are about engineering ("Head of Engineering", "VP Engineering", "Director of AI" stay).
 */
export function excludedTitle(title: string, keywords: string[] = DEFAULT_EXCLUDE_TITLE_KEYWORDS): string | null {
  const t = (title ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (isCoreRole(t)) return null; // founder's core targets are never excluded
  const head = roleHead(t);
  const engineering = ENGINEERING.test(head);
  for (const raw of keywords) {
    const k = raw.trim().toLowerCase();
    if (!k) continue;
    if (!new RegExp(`(^|[^a-z0-9])${esc(k)}s?($|[^a-z0-9])`, "i").test(head)) continue;
    if (SOFT.has(k) && engineering) continue;
    return k;
  }
  if (EXEC.test(head) && !ENGINEERING.test(t) && !/\b(technology|data|security|product engineering|r&d|research)\b/i.test(t)) return "non-engineering leadership";
  return null;
}

/**
 * Founder's core targets, applied to first: Software / Frontend / Backend / Full-stack engineers and developers
 * (any seniority), plus Tech Lead, Engineering Manager, AI / ML / LLM Engineer and Architect.
 */
const CORE = [
  /\b(software|front[- ]?end|back[- ]?end|full[- ]?stack|web|product|application|react|node(\.?js)?|typescript|javascript|ai|ml|llm|machine learning)\s+(engineer|developer)s?\b/i,
  /\b(engineer|developer)\b.*\b(front[- ]?end|back[- ]?end|full[- ]?stack)\b/i,
  /\b(staff|principal|senior|lead) (engineer|developer)\b/i,
  /\btech(nical)? lead\b|\bengineering (manager|lead)\b|\barchitect\b/i,
];

/** True for the founder's core target roles (never excluded by excludedTitle with the default list). */
export function isCoreRole(title: string): boolean {
  return CORE.some((re) => re.test(title ?? ""));
}
