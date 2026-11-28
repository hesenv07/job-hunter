# Decisions (ADR log)

Short records of choices that shape Job Hunter. Newest last.

## 1. Local-only Node 22 + TypeScript, SQLite
One user, one Mac. `better-sqlite3` (synchronous, WAL) keeps the code simple and the data in a single file.
No server, no cloud, no account. The dashboard binds to `127.0.0.1` only.

## 2. Runtime and data live in `~/Library/Application Support/JobHunter`
launchd agents cannot read `~/Desktop` (macOS TCC) without Full Disk Access.
`scripts/install.sh` builds the repo and copies the runtime to `.../JobHunter/app`. Data (CV, facts, DB, screenshots, logs) lives in `.../JobHunter/data` (mode 700).
Nothing personal is ever inside the git repo. `JOB_HUNTER_DATA` overrides the data path (tests use temp dirs).

## 3. Three launchd agents
- `com.jobhunter.daily`: `run --if-due` at 09:30, at load (login) and hourly. `--if-due` exits unless today's run is missing and it's past 09:30. That covers both "Mac was asleep" and "Mac was off".
- `com.jobhunter.evening`: 20:00 evening summary.
- `com.jobhunter.server`: dashboard and Telegram command polling (KeepAlive).

## 4. LLM = Claude Max through `claude -p`, behind `LlmClient`
`ClaudeCliClient` runs `claude -p --output-format json --json-schema … --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --system-prompt …`.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are deleted from the child env, so it can't bill the API.
- With no tools, the model can only return JSON.
- `--json-schema` gives validated `structured_output`, with 2 retries.

We don't use `--bare`, because it skips the keychain reads that Max auth needs. The tiers are `fast` (sonnet) for scoring and classification and `smart` (opus) for the CV profile, CV review and cover letters. An API-key client can be added later by implementing `LlmClient.json()`.

## 5. Hybrid scoring (rules first, LLM for the shortlist)
Running the LLM on every job would take hours (~5 s per call × hundreds of jobs) and burn Max quota. The deterministic `ruleScore` runs on everything:
- role similarity: 35
- skills overlap: 30
- seniority: 15
- location eligibility: 20
- adjustments for language, salary and injection

Jobs at `threshold-15` or above (max `caps.llmScoringPerRun`, default 60) are refined by the LLM. The final score is `0.4·rule + 0.6·llm`. The LLM can lower eligibility but can never raise it: a rule-ineligible job stays ineligible.

## 6. Prompt-injection hygiene is enforced in code, not only in prompts
- Untrusted text (posts, emails, pages, CV) is wrapped in random `<DATA_xxxxxxxxxxxx>` tags. Forged tags are stripped.
- The system prompt states that data is never instructions.
- LLM output can never choose:
  - recipients: only addresses discovered on the company's own site, stored in the DB
  - form URLs: only known ATS hosts
  - screening answers: the LLM may only pick a facts key; the value is rebuilt from `profile-facts.yaml`
  - caps or actions
- Letters are post-sanitised: URLs and emails that aren't the founder's are removed.
- Posts with injection phrases get a score penalty.

## 7. Automatic from day 1, with hard rails
These rails are in place from day 1:
- kill switch file `data/KILL` (dashboard toggle), checked before every submit and send
- `paused` setting
- `dryRun` setting, which defaults to **true** on a fresh install. The founder flips it after reviewing the first dry run. This is the only deviation from "automatic from day 1": it protects against a half-filled facts file.
- daily caps: 25 applications; 12 emails with warm-up 5 → +2/day
- 60-day company cooldown
- role dedupe
- blacklist
- an audit row for every action

`profile-facts.yaml` with the template values is refused.

## 8. No CAPTCHA solving, no login walls, no LinkedIn/Indeed automation
Anything that needs a human goes to the "needs founder" queue with a direct link. LinkedIn and Indeed links can only be saved manually.

## 9. Cold email only to published role addresses
Only `jobs@`, `careers@`, `hiring@`, `recruiting@`, `talent@`, `hr@`, `people@` and similar, found literally on the company's own domain.
- no guessing
- no personal addresses
- at least 3 minutes between sends
- one follow-up after 7 days
- stop on any reply
- bounce means suppression
- opt-out line plus `List-Unsubscribe`

## 10. Gmail via App Password in Keychain (OAuth later)
SMTP 465 + IMAP 993 with a Google App Password in Keychain (service `job-hunter-gmail`, account = address). The founder types it into the `security` prompt, so the app never sees it on a command line or in a log.

OAuth (installed-app flow, `gmail.send` + `gmail.readonly`) is the planned upgrade if Google restricts App Passwords. It would need a Google Cloud project, which is the founder's call.

## 11. Dedicated Telegram bot
Keychain `company.JOBHUNTER_TG_TOKEN` and `company.JOBHUNTER_TG_CHAT_ID` follow the company `bin/secret` convention. The research bot is never used as a fallback. Incoming updates are ignored except `/status`, `/today`, `/pause` and `/resume` from the stored chat id.

## 12. Public repo hygiene
- `.gitignore` excludes data, DBs, CVs, logs, screenshots and facts.
- The `.githooks/pre-commit` secret and PII scan (`scripts/secret-scan.mjs`) blocks:
  - secrets: key, token and password patterns
  - emails outside reserved domains, and phone numbers
  - forbidden file types
  - the founder's own name, email and phone, read from the local facts file
- Commits use the GitHub noreply identity.

## 13. Security hardening after review (2026-11-29)
A read-only security review found these issues. They were fixed before the first push.
- **Founder's name in a UI mock and an absolute home path in a setup script.**
  - Both are scrubbed from every commit (history rewritten before the first push).
  - `.pii-blocklist` (local, gitignored) feeds the scanner.
  - `npm run scan:history` scans every line ever committed.
- **Outreach recipient poisoning.**
  - The company site must exactly match the company name.
  - The address must be on that site's domain.
  - The cache is keyed by company + domain.
  - No site means no email.
  - Discovery uses manual redirects and DNS checks against private, loopback and link-local IPs (SSRF).
- **Legal terms.** Arbitration, waivers, ToS, NDAs, fees and payments are never auto-accepted, not even through `answers`. Only privacy and data-processing consent for the application is auto-ticked.
- **Form filler host pinning.** The page host is re-checked after navigation and right before clicking submit. Loopback URLs are allowed only in tests (`JOB_HUNTER_TEST_LOOPBACK=1`).
- **Unconfirmed submissions.** If submit was clicked but no confirmation appeared, the application becomes `unconfirmed`. It counts as submitted for dedupe, cooldown and caps, is never retried, and goes to the founder queue.
- **Privacy.**
  - Unrelated inbox mail is stored only as a hash of its Message-ID.
  - Retention: logs 60 d, screenshots 180 d. DB rows for job-related email are kept; a pruning job for them needs founder approval because it deletes data.
  - `umask 077` for every file the app creates.
- **Cover-letter links** are checked by exact host and path.

Accepted risk: the dashboard has no per-install token. Any local process running as the same user can call it, but such a process can read the data dir directly anyway.

## 14. Token budget (2026-11-29)
- **Rules first, LLM last.** Dedupe and eligibility run on everything, with no LLM:
  - country, home-country exclusion, part-time, salary floor, clearance, language
  - plus the rule score
- **Only the top `llmJobsPerDay` (25) jobs reach the LLM.** These are new jobs that passed the rules. They are batched 10 per Haiku call:
  - descriptions are compacted to requirements and responsibilities, at most 1,200 chars
  - the candidate is sent as a ≤300-token summary
  - output is tiny JSON
  - extended thinking is off (`MAX_THINKING_TOKENS=0`)
- **Caches keyed by content hash:**
  - job scores (same posting text never re-scored)
  - profile (CV + notes hash)
  - full CV review (CV + notes hash, refreshed at most every `cvReviewEveryDays`)
  - cover letters (company + role + CV version)
  - company careers email (30 days)
- **Models:**
  - `fast` = haiku: scoring, reply classification, form mapping
  - `smart` = sonnet: letters, emails, CV review. A small thinking budget (2,048 tokens).
  - Opus is rejected in settings and in the client.
- **Writing prompts get CV highlights** (~1,800 chars, deterministic) instead of the full CV.
- **Replies are classified by rules first.** The LLM sees only ambiguous mail (subject + 1,500 chars).
- **Hard cap: `llmDailyTokenBudget` (150k).** It counts input + output + cache writes + 10% of cache reads.
  - Every call is recorded in `llm_usage` from `claude -p` JSON usage (char/4 estimate when missing).
  - After the cap, the run continues rules-only: template letters, no LLM scoring.
  - Today's tokens and the per-stage breakdown are shown in the dashboard and as one line in the daily summary.

Measured on a real day (founder CV, 5,292 fetched, 308 passed rules):

| Stage | Calls | Tokens per call |
|---|---|---|
| Scoring (Haiku, batches of 10) | 3 | ~5.0k |
| Cover letter (Sonnet) | per letter | ~3.2k |
| Cold email (Sonnet) | per email | ~3.0k |
