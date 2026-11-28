#!/usr/bin/env node
// Secret / PII scanner (gitleaks-style, zero dependencies).
//   node scripts/secret-scan.mjs            -> scans files staged for commit (pre-commit hook)
//   node scripts/secret-scan.mjs --all      -> scans every tracked + untracked-not-ignored file
//   node scripts/secret-scan.mjs --files a b
// Exit code 1 when something is found. Allow a single line with the marker `secret-scan:allow`.
//
// Besides generic secret patterns it also blocks the founder's own personal strings
// (name, email, phone...) read from LOCAL files that are never committed:
//   - .pii-blocklist (repo root, gitignored)  one literal per line
//   - $JOB_HUNTER_DATA or ~/Library/Application Support/JobHunter/data/pii-blocklist.txt
//   - values of name/email/phone/linkedin/github in data/profile-facts.yaml
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename, extname } from "node:path";

const args = process.argv.slice(2);
const mode = args.includes("--history") ? "history" : args.includes("--all") ? "all" : args.includes("--files") ? "files" : "staged";

function git(...a) {
  return execFileSync("git", a, { encoding: "utf8" });
}

let files;
if (mode === "history") files = [];
else if (mode === "staged") files = git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n");
else if (mode === "all") files = git("ls-files", "--cached", "--others", "--exclude-standard").split("\n");
else files = args.slice(args.indexOf("--files") + 1);
files = files.filter(Boolean);

// ---- forbidden files (personal data must never be committed) ----
const FORBIDDEN_FILE = [
  { re: /(^|\/)data\//, why: "runtime data directory" },
  { re: /\.(db|sqlite3?|db-wal|db-shm)$/i, why: "database file" },
  { re: /\.(pdf|docx?|odt|rtf|pages)$/i, why: "document (CV?)" },
  { re: /(^|\/)profile-facts\.yaml$/, why: "founder facts file (use examples/profile-facts.example.yaml)" },
  { re: /(^|\/)\.env(\.|$)/, why: "env file" },
  { re: /\.(pem|key|p12|pfx|keychain)$/i, why: "key material" },
  { re: /\.log$/i, why: "log file" },
  { re: /(^|\/)screenshots?\//i, why: "screenshots" },
  { re: /(^|\/)\.pii-blocklist$/, why: "local PII blocklist" },
];

// ---- content rules ----
const RULES = [
  { id: "private-key", re: /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { id: "aws-access-key", re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_\-]{35}\b/ },
  { id: "google-oauth-secret", re: /\bGOCSPX-[0-9A-Za-z_\-]{20,}\b/ },
  { id: "github-token", re: /\b(ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{30,}\b|\bgithub_pat_[0-9A-Za-z_]{40,}\b/ },
  { id: "anthropic-key", re: /\bsk-ant-[0-9A-Za-z_\-]{20,}/ },
  { id: "openai-key", re: /\bsk-(proj-)?[0-9A-Za-z]{32,}\b/ },
  { id: "slack-token", re: /\bxox[abprs]-[0-9A-Za-z\-]{10,}/ },
  { id: "telegram-bot-token", re: /\b\d{8,10}:AA[0-9A-Za-z_\-]{33}\b/ },
  { id: "jwt", re: /\beyJ[0-9A-Za-z_\-]{10,}\.eyJ[0-9A-Za-z_\-]{10,}\.[0-9A-Za-z_\-]{10,}/ },
  { id: "google-app-password", re: /(app[_\s-]?pass(word)?|smtp[_\s-]?pass(word)?)\W{0,5}["'`]?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\b/i },
  {
    id: "hardcoded-password",
    re: /\b(password|passwd|pwd|secret|api[_-]?key|token)\b\s*[:=]\s*["'`][^"'`\s$<{]{8,}["'`]/i,
  },
  // personal-ish data
  {
    id: "email-address",
    re: /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g,
    allow: (m) =>
      /@(example\.(com|org|net)|test\.(com|local)|anthropic\.com|users\.noreply\.github\.com|localhost)$/i.test(m) || /\.(example|invalid|test|localhost)$/i.test(m) ||
      /^(noreply|no-reply|jobs|careers|hiring|hr|recruiting|talent|you|me|someone|founder|test|user|jane\.doe|john\.doe|applicant|candidate)@/i.test(m) ||
      /\.(png|jpe?g|svg|gif|webp)$/i.test(m) || /@\d/.test(m),
  },
  {
    id: "phone-number",
    re: /(?<![\w.\-/#:])\+\d{1,3}[\s\-]?\(?\d{2,4}\)?[\s\-]?\d{3}[\s\-]?\d{2,4}([\s\-]?\d{2})?(?![\w])/g,
    allow: (m) => /^\+1[\s\-]?\(?555\)?/.test(m) || /^\+0+/.test(m) || /^\+99[0-9][\s\-]?0{2}/.test(m),
  },
];

function loadPersonalBlocklist() {
  const out = new Set();
  const add = (s) => {
    s = String(s ?? "").trim();
    if (s.length >= 5 && !s.startsWith("#")) out.add(s.toLowerCase());
  };
  const dataDir = process.env.JOB_HUNTER_DATA || join(homedir(), "Library/Application Support/JobHunter/data");
  for (const f of [".pii-blocklist", join(dataDir, "pii-blocklist.txt")]) {
    if (existsSync(f)) readFileSync(f, "utf8").split("\n").forEach(add);
  }
  const facts = join(dataDir, "profile-facts.yaml");
  if (existsSync(facts)) {
    const txt = readFileSync(facts, "utf8");
    for (const key of ["full_name", "first_name", "last_name", "email", "phone", "linkedin", "github", "website", "address"]) {
      const m = txt.match(new RegExp(`^\\s*${key}\\s*:\\s*["']?([^"'\\n#]+)`, "m"));
      if (m && !/example|your |todo|^\s*$/i.test(m[1])) add(m[1]);
    }
  }
  return [...out];
}

// The repo's own public URL (e.g. github.com/<owner>/job-hunter) is not personal data.
let repoUrl = "";
try { repoUrl = git("remote", "get-url", "origin").trim().replace(/\.git$/, "").toLowerCase(); } catch { /* no remote */ }
const personal = loadPersonalBlocklist().filter((p) => !(repoUrl && p.startsWith("http") && repoUrl.startsWith(p.replace(/\/+$/, ""))));
const findings = [];
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".zip", ".gz"]);
const SKIP_CONTENT = [/^package-lock\.json$/, /^scripts\/secret-scan\.mjs$/, /^tests\/secret-scan\.test\.ts$/];

for (const f of files) {
  for (const fb of FORBIDDEN_FILE) if (fb.re.test(f)) findings.push({ file: f, line: 0, rule: "forbidden-file", detail: fb.why });
  if (!existsSync(f) || statSync(f).isDirectory()) continue;
  if (BINARY_EXT.has(extname(f).toLowerCase())) continue;
  if (SKIP_CONTENT.some((r) => r.test(f))) continue;
  let text;
  if (mode === "staged") {
    try { text = git("show", `:${f}`); } catch { text = readFileSync(f, "utf8"); }
  } else text = readFileSync(f, "utf8");
  if (text.includes("\u0000")) continue;
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (line.includes("secret-scan:allow")) return;
    for (const r of RULES) {
      const re = new RegExp(r.re.source, r.re.flags.includes("g") ? r.re.flags : r.re.flags + "g");
      for (const m of line.matchAll(re)) {
        if (r.allow && r.allow(m[0])) continue;
        findings.push({ file: f, line: i + 1, rule: r.id, detail: redact(m[0]) });
      }
    }
    const low = line.toLowerCase();
    for (const p of personal) if (low.includes(p)) findings.push({ file: f, line: i + 1, rule: "personal-data", detail: redact(p) });
  });
}

// --history: every line ever added in any commit, plus every path ever tracked.
if (mode === "history") {
  const paths = new Set(git("log", "--all", "--name-only", "--format=").split("\n").filter(Boolean));
  for (const f of paths) for (const fb of FORBIDDEN_FILE) if (fb.re.test(f)) findings.push({ file: f, line: 0, rule: "forbidden-file(history)", detail: fb.why });
  const log = execFileSync("git", ["log", "-p", "--all", "--format=@@commit %h", "--no-color", "--unified=0"], { encoding: "utf8", maxBuffer: 1 << 30 });
  let commit = "";
  let file = "";
  for (const line of log.split("\n")) {
    if (line.startsWith("@@commit ")) { commit = line.slice(9); continue; }
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    if (SKIP_CONTENT.some((r) => r.test(file)) || line.includes("secret-scan:allow")) continue;
    const body = line.slice(1);
    for (const r of RULES) {
      const re = new RegExp(r.re.source, r.re.flags.includes("g") ? r.re.flags : r.re.flags + "g");
      for (const m of body.matchAll(re)) {
        if (r.allow && r.allow(m[0])) continue;
        findings.push({ file: `${commit}:${file}`, line: 0, rule: r.id, detail: redact(m[0]) });
      }
    }
    const low = body.toLowerCase();
    for (const p of personal) if (low.includes(p)) findings.push({ file: `${commit}:${file}`, line: 0, rule: "personal-data", detail: redact(p) });
  }
}

function redact(s) {
  s = String(s);
  return s.length <= 6 ? "***" : s.slice(0, 3) + "***" + s.slice(-2);
}

if (findings.length) {
  console.error(`\nsecret-scan: ${findings.length} problem(s) found — commit blocked.\n`);
  for (const x of findings) console.error(`  ${x.file}:${x.line}  [${x.rule}]  ${x.detail}`);
  console.error(`\nFix the file, or add "secret-scan:allow" to a line that is a false positive.\n`);
  process.exit(1);
}
if (mode === "history") console.log("secret-scan: git history clean.");
else if (mode !== "staged") console.log(`secret-scan: ${files.length} files clean.`);
