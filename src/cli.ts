#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDb } from "./db/index.js";
import { paths, ensureDataDirs } from "./config/paths.js";
import { loadSettings, saveSettings } from "./config/settings.js";
import { loadFacts } from "./config/facts.js";
import { isHalted, setKill } from "./core/killswitch.js";
import { log } from "./core/log.js";
import { getLlm } from "./llm/claudeCli.js";
import { loadCvState, applyOverrides } from "./cv/profile.js";
import { analyzeCv } from "./cv/analyze.js";
import { findActiveCv } from "./cv/extract.js";
import { runDaily, sendRunSummary, isRunning } from "./run/daily.js";
import type { CandidateProfile } from "./types.js";

const HELP = `job-hunter <command> [options]

  run [--dry-run] [--no-apply] [--no-email] [--no-inbox] [--no-notify] [--no-llm]
      [--sources a,b] [--profile file.json] [--if-due]   one full daily run
  serve                         dashboard on http://127.0.0.1:<port> (+ Telegram /commands)
  cv                            analyze the CV now and print the report
  summary [--evening] [--send]  print (and optionally send) today's Azerbaijani summary
  status                        show setup + last run
  kill on|off                   global kill switch (nothing is submitted/sent while on)
  pause | resume                pause/resume scheduled runs
  doctor                        check setup (CV, facts, Gmail, Telegram, claude CLI)
`;

function flag(args: string[], name: string): boolean { return args.includes(name); }
function opt(args: string[], name: string): string | undefined { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; }

async function main() {
  process.umask(0o077); // DB, screenshots, logs, letters: owner-only
  const [cmd, ...args] = process.argv.slice(2);
  ensureDataDirs();
  switch (cmd) {
    case "run": {
      const profilePath = opt(args, "--profile");
      const profileOverride = profilePath ? (JSON.parse(readFileSync(profilePath, "utf8")) as CandidateProfile) : undefined;
      const r = await runDaily({
        dryRun: flag(args, "--dry-run"), noApply: flag(args, "--no-apply"), noEmail: flag(args, "--no-email"), noInbox: flag(args, "--no-inbox"),
        noNotify: flag(args, "--no-notify"), noLlm: flag(args, "--no-llm"), ifDue: flag(args, "--if-due"),
        sources: opt(args, "--sources")?.split(",").map((s) => s.trim()).filter(Boolean), profileOverride,
      });
      console.log(JSON.stringify({ runId: r.runId, status: r.status, stats: r.stats ? { ...r.stats, topMatches: r.stats.topMatches.slice(0, 10) } : null }, null, 2));
      process.exitCode = r.status === "error" ? 1 : 0;
      break;
    }
    case "serve": return serve();
    case "cv": {
      const db = getDb();
      const llm = getLlm();
      const st = await loadCvState(db, llm, { forceProfile: flag(args, "--reprofile") });
      if (!st) { console.log(`No CV found. Put your CV (PDF/DOCX) in: ${paths.cvDir}`); process.exitCode = 1; return; }
      const profile = applyOverrides(st.profile, loadFacts(), loadSettings());
      const rep = await analyzeCv(db, llm, { cvVersionId: st.versionId, text: st.text, pages: st.pages, ext: st.cv.ext, profile, forceReview: flag(args, "--force") });
      console.log(JSON.stringify({ profile: { targetRoles: profile.targetRoles, seniority: profile.seniority, years: profile.yearsExperience, skills: profile.primarySkills }, report: rep }, null, 2));
      break;
    }
    case "summary": {
      const db = getDb();
      const kind = flag(args, "--evening") ? "evening" : "run";
      if (flag(args, "--send")) { const s = await sendRunSummary(db, kind); console.log(s.text); }
      else { const { buildDailySummary } = await import("./notify/summary.js"); console.log(buildDailySummary(db, { kind }).text); }
      break;
    }
    case "kill": setKill(args[0] !== "off"); console.log(isHalted()); break;
    case "pause": saveSettings({ paused: true }); console.log("paused"); break;
    case "resume": saveSettings({ paused: false }); console.log("resumed"); break;
    case "status":
    case "doctor": {
      const d = await doctor();
      for (const [k, v] of Object.entries(d)) console.log(`${v.ok ? "OK  " : "MISS"} ${k.padEnd(10)} ${v.hint}`);
      if (cmd === "status") {
        const r = getDb().prepare("SELECT id, started_at, status, dry_run, stats_json FROM runs ORDER BY id DESC LIMIT 1").get();
        console.log("last run:", r ?? "none");
      }
      break;
    }
    default:
      console.log(HELP);
  }
}

async function doctor() {
  const s = loadSettings();
  const { getGmailAppPassword } = await import("./mail/secrets.js");
  const { hasTelegramConfig } = await import("./notify/telegram.js");
  const { findClaude } = await import("./llm/claudeCli.js");
  const cv = findActiveCv();
  let facts: { ok: boolean; hint: string };
  try { facts = loadFacts() ? { ok: true, hint: paths.facts } : { ok: false, hint: `copy examples/profile-facts.example.yaml to ${paths.facts} and fill it` }; }
  catch (e) { facts = { ok: false, hint: `profile-facts.yaml invalid: ${(e as Error).message.slice(0, 200)}` }; }
  return {
    cv: cv ? { ok: true, hint: cv.filename } : { ok: false, hint: `put your CV (PDF) in ${paths.cvDir}` },
    facts,
    gmail: s.gmailAddress && getGmailAppPassword(s.gmailAddress) ? { ok: true, hint: "App Password in Keychain" } : { ok: false, hint: "npm run setup:gmail" },
    telegram: hasTelegramConfig() ? { ok: true, hint: "Job Hunter bot configured" } : { ok: false, hint: "npm run setup:telegram" },
    claude: existsSync(findClaude()) ? { ok: true, hint: findClaude() } : { ok: false, hint: "install Claude Code and log in with your Max account" },
    mode: { ok: !s.dryRun, hint: s.dryRun ? "DRY-RUN (set dryRun=false in dashboard settings to go live)" : "LIVE" },
    halted: { ok: !isHalted().halted, hint: isHalted().reason ?? "running allowed" },
  };
}

async function serve() {
  const { serve: honoServe } = await import("@hono/node-server");
  const { createApp } = await import("./server/app.js");
  const { buildDailySummary } = await import("./notify/summary.js");
  const { getGmailAppPassword } = await import("./mail/secrets.js");
  const { hasTelegramConfig } = await import("./notify/telegram.js");
  const db = getDb();
  const settings = loadSettings();
  const self = fileURLToPath(import.meta.url);
  const spawnCli = (cliArgs: string[]) => {
    const child = spawn(process.execPath, [...process.execArgv, self, ...cliArgs], { detached: true, stdio: "ignore", env: process.env });
    child.unref();
  };
  const app = createApp({
    db,
    isRunning,
    startRun: (dryRun) => {
      if (isRunning()) return { started: false, reason: "already_running" };
      spawnCli(["run", ...(dryRun ? ["--dry-run"] : [])]);
      return { started: true };
    },
    startCvAnalysis: () => {
      if (!findActiveCv()) return { started: false, reason: "no_cv" };
      spawnCli(["cv"]);
      return { started: true };
    },
    summaryToday: () => buildDailySummary(db, { kind: "run" }),
    hasGmail: () => { const s = loadSettings(); return !!s.gmailAddress && !!getGmailAppPassword(s.gmailAddress); },
    hasTelegram: () => hasTelegramConfig(),
  });
  honoServe({ fetch: app.fetch, port: settings.dashboardPort, hostname: "127.0.0.1" }, (i) => log.info(`dashboard: http://127.0.0.1:${i.port}`));

  // Telegram commands from the founder's own chat only.
  if (settings.telegramEnabled && hasTelegramConfig()) {
    const { pollCommands } = await import("./notify/bot.js");
    pollCommands({
      status: async () => { const o = buildDailySummary(db, { kind: "run" }); return o.html; },
      today: async () => buildDailySummary(db, { kind: "run" }).html,
      pause: async () => { saveSettings({ paused: true }); return "⏸ Dayandırıldı (pause). /resume ilə davam et."; },
      resume: async () => { saveSettings({ paused: false }); return "▶️ Davam edir (resume)."; },
    }).catch((e: Error) => log.warn(`telegram polling stopped: ${e.message}`));
  }
}

main().catch((e) => {
  log.error((e as Error).stack ?? String(e));
  process.exitCode = 1;
});
