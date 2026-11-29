import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { Settings } from "../types.js";
import { paths, ensureDataDirs } from "./paths.js";
import { DEFAULT_EXCLUDE_TITLE_KEYWORDS } from "../match/titleFilter.js";

export const DEFAULT_SETTINGS: Settings = {
  paused: false,
  dryRun: true, // founder flips to false after the first reviewed dry run
  targetRoles: [],
  extraKeywords: [],
  countriesInclude: [],
  countriesExclude: [],
  remote: true,
  relocation: true,
  scoreThreshold: 55, // founder: "even if only somewhat suitable, apply"
  minMonthlyUsd: 1500,
  excludePartTime: true,
  excludeTitleKeywords: [...DEFAULT_EXCLUDE_TITLE_KEYWORDS], // founder: engineering roles only (title match)
  models: { fast: "haiku", smart: "sonnet" },
  llmDailyTokenBudget: 400000, // Claude Max; 60% discovery / 40% apply reserve (see llm/claudeCli.ts)
  llmJobsPerDay: 40,
  cvReviewEveryDays: 7,
  caps: {
    applicationsPerDay: 80, // ATS forms: no warm-up (warm-up below is for Gmail cold e-mail only)
    emailsPerDay: 20,
    emailSpacingSeconds: 180,
    warmupStart: 8,
    warmupStep: 3,
    followUpAfterDays: 7,
    llmScoringPerRun: 60,
    sameCompanyCooldownDays: 14, // founder: high volume; different roles at one company are fine after 2 weeks
  },
  blacklist: { companies: [], keywords: [], countries: [] },
  sources: {},
  outreachEnabled: true,
  autoApplyEnabled: true,
  gmailAddress: "",
  telegramEnabled: true,
  dashboardPort: 4310,
  browserChannel: "chrome",
  scheduleHour: 9,
  scheduleMinute: 30,
  verificationRelay: true,
  maxJobAgeDays: 60, // founder types Greenhouse e-mail codes to the bot; never read from IMAP
};

const str = z.string().max(200);
export const SettingsSchema = z.object({
  paused: z.boolean(),
  dryRun: z.boolean(),
  targetRoles: z.array(str).max(30),
  extraKeywords: z.array(str).max(100),
  countriesInclude: z.array(str).max(250),
  countriesExclude: z.array(str).max(250),
  remote: z.boolean(),
  relocation: z.boolean(),
  scoreThreshold: z.number().int().min(0).max(100),
  minMonthlyUsd: z.number().int().min(0).max(100000),
  excludePartTime: z.boolean(),
  excludeTitleKeywords: z.array(str).max(200),
  models: z.object({
    fast: z.string().min(1).max(80).refine((m) => !/opus/i.test(m), "Opus is not allowed (token cost)"),
    smart: z.string().min(1).max(80).refine((m) => !/opus/i.test(m), "Opus is not allowed (token cost)"),
  }),
  llmDailyTokenBudget: z.number().int().min(0).max(5_000_000),
  llmJobsPerDay: z.number().int().min(0).max(500),
  cvReviewEveryDays: z.number().int().min(1).max(60),
  caps: z.object({
    applicationsPerDay: z.number().int().min(0).max(100),
    emailsPerDay: z.number().int().min(0).max(50),
    emailSpacingSeconds: z.number().int().min(60).max(3600),
    warmupStart: z.number().int().min(0).max(50),
    warmupStep: z.number().int().min(0).max(10),
    followUpAfterDays: z.number().int().min(3).max(30),
    llmScoringPerRun: z.number().int().min(0).max(200),
    sameCompanyCooldownDays: z.number().int().min(14).max(365),
  }),
  blacklist: z.object({ companies: z.array(str), keywords: z.array(str), countries: z.array(str) }),
  sources: z.record(z.string(), z.boolean()),
  outreachEnabled: z.boolean(),
  autoApplyEnabled: z.boolean(),
  gmailAddress: z.string().max(200).refine((s) => s === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), "invalid email"),
  telegramEnabled: z.boolean(),
  dashboardPort: z.number().int().min(1024).max(65535),
  browserChannel: z.enum(["chrome", "chromium"]),
  scheduleHour: z.number().int().min(0).max(23),
  scheduleMinute: z.number().int().min(0).max(59),
  verificationRelay: z.boolean(),
  maxJobAgeDays: z.number().int().min(7).max(365),
});

function merge<T>(base: T, over: unknown): T {
  if (over === null || typeof over !== "object" || Array.isArray(over)) return (over ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b && typeof b === "object" && !Array.isArray(b) ? merge(b, v) : v;
  }
  return out as T;
}

export function loadSettings(): Settings {
  if (!existsSync(paths.settings)) return structuredClone(DEFAULT_SETTINGS);
  const raw = JSON.parse(readFileSync(paths.settings, "utf8"));
  const merged = merge(structuredClone(DEFAULT_SETTINGS), raw);
  return SettingsSchema.parse(merged) as Settings;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  ensureDataDirs();
  const next = SettingsSchema.parse(merge(loadSettings(), patch)) as Settings;
  writeFileSync(paths.settings, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/** Number of cold emails allowed today given warm-up: start + step * daysSinceFirstSend, capped. */
export function emailCapForDay(s: Settings, daysSinceFirstSend: number | null): number {
  if (daysSinceFirstSend === null) return Math.min(s.caps.warmupStart, s.caps.emailsPerDay);
  return Math.min(s.caps.emailsPerDay, s.caps.warmupStart + s.caps.warmupStep * Math.max(0, daysSinceFirstSend));
}
