import { existsSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import type { ProfileFacts } from "../types.js";
import { paths } from "./paths.js";

const numOrStr = z.union([z.number(), z.string()]).optional();

const FactsSchema = z.object({
  writing_rules: z.array(z.string().max(500)).max(20).optional(),
  forbidden_claims: z.array(z.string().max(300)).max(30).optional(),
  full_name: z.string().min(1),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  email: z.string().email(),
  phone: z.string().optional(),
  location: z.string().optional(),
  current_city: z.string().optional(),
  current_country: z.string().optional(),
  citizenship: z.array(z.string()).optional(),
  skill_years: z.record(z.string(), z.number()).optional(),
  relocation_regions: z.array(z.string()).optional(),
  relocation_assistance_needed: z.boolean().optional(),
  relocation_assistance_note: z.string().optional(),
  salary_strategy: z.object({
    remote_text: z.string(), remote_monthly_usd: z.number(), remote_annual_usd: z.number(),
    onsite_multiplier: z.number().positive(), onsite_floor_usd_year: z.number().positive(),
  }).partial().optional(),
  remote_timezone_overlap: z.string().optional(),
  salary_expectations: z.object({
    remote_monthly_usd: numOrStr, eu_annual_eur: numOrStr, uk_annual_gbp: numOrStr, us_annual_usd: numOrStr,
    other: z.string().optional(),
  }).partial().optional(),
  employment_types: z.array(z.string()).optional(),
  education: z.array(z.union([z.string(), z.object({
    degree: z.string().optional(), field: z.string().optional(), school: z.string().optional(),
    year: z.union([z.number(), z.string()]).optional(),
  })])).optional(),
  eeo: z.object({ gender: z.string().optional(), race: z.string().optional(), veteran: z.string().optional(), disability: z.string().optional() }).partial().optional(),
  referral: z.string().nullable().optional(),
  previously_employed_at: z.array(z.string()).optional(),
  over_18: z.boolean().optional(),
  background_check_ok: z.boolean().optional(),
  security_clearance: z.string().optional(),
  travel_max_percent: z.number().optional(),
  consent_policy: z.object({
    privacy_data_processing: z.boolean().optional(), marketing: z.boolean().optional(),
    arbitration: z.enum(["founder", "accept"]).optional(), terms_acknowledgement: z.enum(["founder", "accept"]).optional(), certify_truthful: z.enum(["founder", "yes"]).optional(),
  }).partial().optional(),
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
  languages: z.array(z.union([z.string(), z.object({ language: z.string(), level: z.string().optional() })])).optional(),
  pronouns: z.string().optional(),
  how_did_you_hear: z.string().optional(),
  answers: z.record(z.string(), z.string()).optional(),
  eeo_default: z.string().optional(),
}).passthrough();

const isTodoString = (v: unknown): v is string => typeof v === "string" && v.trim().toUpperCase().startsWith("TODO");

/** Dotted keys of every value that is the string "TODO" (or starts with "TODO"), at any depth. */
export function factsTodos(f: unknown, prefix = ""): string[] {
  const out: string[] = [];
  if (isTodoString(f)) return [prefix || "(root)"];
  if (Array.isArray(f)) f.forEach((v, i) => out.push(...factsTodos(v, prefix ? `${prefix}.${i}` : String(i))));
  else if (f && typeof f === "object") {
    for (const [k, v] of Object.entries(f as Record<string, unknown>)) out.push(...factsTodos(v, prefix ? `${prefix}.${k}` : k));
  }
  return out;
}

/** Deep copy without TODO values (object keys dropped, array items removed). */
export function stripTodos<T>(f: T): T {
  if (isTodoString(f)) return undefined as T;
  if (Array.isArray(f)) return f.filter((v) => !isTodoString(v)).map((v) => stripTodos(v)) as T;
  if (f && typeof f === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f as Record<string, unknown>)) if (!isTodoString(v)) o[k] = stripTodos(v);
    return o as T;
  }
  return f;
}

/** Parses facts. TODO-valued fields are dropped (treated as missing); loadFacts() refuses to run while any exist. */
export function parseFacts(text: string): ProfileFacts {
  const f = FactsSchema.parse(stripTodos(YAML.parse(text))) as ProfileFacts;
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
  const text = readFileSync(paths.facts, "utf8");
  const todos = factsTodos(YAML.parse(text));
  if (todos.length) throw new Error(`profile-facts.yaml has unconfirmed TODO fields: ${todos.join(", ")}`);
  const f = parseFacts(text);
  if (isPlaceholder(f)) throw new Error("profile-facts.yaml still contains the example values — fill in your real details");
  return f;
}

/** Like loadFacts but never throws (runs continue without facts => no applying/emailing). */
export function tryLoadFacts(): { facts: ProfileFacts | null; error: string | null } {
  try { return { facts: loadFacts(), error: null }; } catch (e) { return { facts: null, error: (e as Error).message }; }
}
