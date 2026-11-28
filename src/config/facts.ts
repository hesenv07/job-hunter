import { existsSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import type { ProfileFacts } from "../types.js";
import { paths } from "./paths.js";

const FactsSchema = z.object({
  full_name: z.string().min(1),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  email: z.string().email(),
  phone: z.string().optional(),
  location: z.string().optional(),
  linkedin: z.string().optional(),
  github: z.string().optional(),
  website: z.string().optional(),
  portfolio: z.string().optional(),
  current_company: z.string().optional(),
  current_title: z.string().optional(),
  years_experience: z.number().optional(),
  work_authorization: z.record(z.string(), z.string()).optional(),
  requires_sponsorship: z.boolean().optional(),
  willing_to_relocate: z.boolean().optional(),
  remote_ok: z.boolean().optional(),
  notice_period: z.string().optional(),
  earliest_start: z.string().optional(),
  salary_expectation: z.string().optional(),
  salary_expectation_usd_year: z.number().optional(),
  languages: z.array(z.string()).optional(),
  pronouns: z.string().optional(),
  how_did_you_hear: z.string().optional(),
  answers: z.record(z.string(), z.string()).optional(),
  eeo_default: z.string().optional(),
}).passthrough();

export function parseFacts(text: string): ProfileFacts {
  const f = FactsSchema.parse(YAML.parse(text)) as ProfileFacts;
  if (!f.first_name || !f.last_name) {
    const parts = f.full_name.trim().split(/\s+/);
    f.first_name ??= parts[0];
    f.last_name ??= parts.slice(1).join(" ") || parts[0];
  }
  return f;
}

/** True while the file still holds the template's fake values (never apply with those). */
export function isPlaceholder(f: ProfileFacts): boolean {
  return /@example\.(com|org)$/i.test(f.email) || /^jane doe$/i.test(f.full_name.trim());
}

export function loadFacts(): ProfileFacts | null {
  if (!existsSync(paths.facts)) return null;
  const f = parseFacts(readFileSync(paths.facts, "utf8"));
  if (isPlaceholder(f)) throw new Error("profile-facts.yaml still contains the example values — fill in your real details");
  return f;
}

/** Like loadFacts but never throws (runs continue without facts => no applying/emailing). */
export function tryLoadFacts(): { facts: ProfileFacts | null; error: string | null } {
  try { return { facts: loadFacts(), error: null }; } catch (e) { return { facts: null, error: (e as Error).message }; }
}
