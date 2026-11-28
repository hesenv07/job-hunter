// Token savers for LLM scoring: compact job text and a short cached profile summary.
import { createHash } from "node:crypto";
import type { CandidateProfile, JobPosting } from "../types.js";

const KEEP_HEAD = /\b(responsibilit|what you('ll| will) (do|own|work on)|the role|your role|you will|requirements?|qualifications?|what we('re| are) looking for|who you are|you have|you bring|must[- ]have|nice[- ]to[- ]have|skills|experience|tech stack|our stack|about the job|location|remote|visa|relocation|sponsor)/i;
const DROP_HEAD = /\b(benefits?|perks|what we offer|why (join|work)|compensation|salary|pay range|equal (opportunity|employment)|eeo|diversity|inclusion|about (us|the company)|who we are|our (mission|values|culture)|privacy|accommodation|disclaimer|how to apply|interview process|recruitment process)/i;
const BOILER = /(equal opportunity employer|regardless of (race|gender|age)|reasonable accommodation|e-verify|we celebrate diversity|privacy notice|candidate privacy|by applying you agree|background check|drug[- ]free|pursuant to|fair chance)/i;

/** Requirements/responsibilities (+ location/visa lines) only, boilerplate stripped, <= max chars. */
export function compactDescription(desc: string, max = 1200): string {
  const lines = (desc ?? "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const kept: string[] = [];
  const notDropped: string[] = [];
  let mode: "keep" | "drop" | "neutral" = "neutral";
  for (const l of lines) {
    const isHead = l.length < 80 && !/[.!?]$/.test(l);
    if (isHead && DROP_HEAD.test(l)) { mode = "drop"; continue; }
    if (isHead && KEEP_HEAD.test(l)) { mode = "keep"; kept.push(`# ${l}`); notDropped.push(`# ${l}`); continue; }
    if (BOILER.test(l) || mode === "drop") continue;
    const line = l.replace(/^[•*-]\s*/, "- ");
    notDropped.push(line);
    if (mode === "keep" || /visa|sponsor|relocat|remote|located in|time ?zone|years|required|must/i.test(l)) kept.push(line);
  }
  // structured post: requirements/responsibilities only; otherwise everything except benefits/EEO/about-us
  let out = (kept.join("\n").length >= 300 ? kept : notDropped).join("\n");
  out = out.replace(/[ \t]+/g, " ");
  return out.length > max ? out.slice(0, max - 1) + "…" : out;
}

/** <= ~300 tokens. Deterministic, so it is effectively cached with the profile. */
export function profileSummary(p: CandidateProfile): string {
  const langs = p.languages.map((l) => `${l.language} ${l.level}`).join(", ");
  const s = [
    `Roles: ${p.targetRoles.slice(0, 6).join("; ")}`,
    `Seniority: ${p.seniority}, ${p.yearsExperience}y`,
    `Skills: ${[...new Set([...p.primarySkills, ...p.skills])].slice(0, 30).join(", ")}`,
    `Langs: ${langs}`,
    `Based: ${p.location}; auth: ${p.workAuthorization.join(", ") || "none"}; needs sponsorship: ${p.needsVisaSponsorship === false ? "no" : "yes"}; remote ok: ${p.openToRemote ? "yes" : "no"}; relocate: ${p.openToRelocation ? "yes" : "no"}`,
  ].join("\n");
  return s.slice(0, 1300);
}

export function sha(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 32);
}

/** Same posting text (e.g. across sources or days) => same hash => never re-scored. */
export function jobContentHash(j: Pick<JobPosting, "title" | "company" | "location" | "description">): string {
  return sha(`${j.title}|${j.company}|${j.location}|${(j.description ?? "").replace(/\s+/g, " ").trim()}`);
}
