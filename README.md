# Job Hunter

A local, automatic job-search and apply agent for one person, running on a Mac.

Every day it:

1. **Finds jobs** from legal, public sources:
   - Remotive, RemoteOK, We Work Remotely, Arbeitnow, Himalayas, Jobicy, HN "Who is hiring", Relocate.me
   - public ATS boards (Greenhouse, Lever, Ashby, Workable, SmartRecruiters) for a seed list of remote- and relocation-friendly companies (several hundred verified boards), which grows automatically from discovered postings.
   - aggregator jobs are **resolved to the employer's own ATS posting** when possible: an ATS link in the posting, one plain public GET of the posting page (robots.txt respected; pages that hide the apply link behind an account are skipped), else the company's board and the posting with the same title. Results are cached and every board found is learned. SmartRecruiters jobs are fetched but not auto-applied (their apply page is a bot-protected single-page app that rejects plain requests), so they never count toward the apply queue.
2. **Scores** each job 0–100 against a profile derived from your CV: role fit, skills, seniority, and remote/relocation eligibility. Exclusions like "must be located in the US" are caught. It also looks at salary and language requirements.
3. **Applies automatically** to Greenhouse, Lever, Ashby and Workable forms with Playwright. It uploads your CV, writes a short truthful cover letter, and answers screening questions **only** from your own `profile-facts.yaml`.
   - CAPTCHAs, login walls, multi-step wizards and unknown required questions are **never bypassed**. They go to a "needs you" queue with a direct link.
4. **Sends capped cold emails** to *publicly published* hiring addresses (`jobs@`, `careers@` …) on a company's own site, with your CV attached.
   - It starts at 5 a day and adds 2 a day up to 12, with at least 3 minutes between emails.
   - It sends one follow-up and stops on any reply. Bounces and opt-outs are suppressed.
5. **Tracks replies** over IMAP and classifies them as interview, rejection, auto-ack or question. Replies are linked to the application.
6. **Analyses your CV every run**:
   - ATS parse problems, missing keywords for the jobs you match, bullets without metrics, length, contact info, gaps
   - a **feedback loop**: reply and interview rate by CV version, role, source, country and keyword, turned into concrete suggestions
   - It never edits your CV or invents experience. You make the changes.
7. **Reports** to you every day in Azerbaijani: a Telegram message from your own bot, a macOS notification and the local dashboard.

Everything runs on your Mac. Your data stays in `~/Library/Application Support/JobHunter/data` and is never in this repo.

## Requirements
- macOS, Node 22 (`brew install node@22`), Google Chrome
- [Claude Code](https://claude.com/claude-code) logged in with a Claude subscription. The LLM runs through `claude -p` and never bills an API key.
- A Gmail account with 2-Step Verification, for an App Password
- Optional: a Telegram bot of your own

## Quick start
```sh
git clone https://github.com/hesenv07/job-hunter && cd job-hunter
npm run install:mac            # build + install runtime + launchd agents
# 1) put your CV (PDF) in ~/Library/Application Support/JobHunter/data/cv/
# 2) fill ~/Library/Application Support/JobHunter/data/profile-facts.yaml
npm run setup:gmail            # App Password -> macOS Keychain (you type it, never echoed)
npm run setup:telegram         # optional daily report bot
node "$HOME/Library/Application Support/JobHunter/app/dist/src/cli.js" doctor
open http://127.0.0.1:4310     # dashboard -> "Run now (dry-run)"
```
The first install is in **dry-run** mode: it does everything except submit and send. Review the dry run in the dashboard, then switch dry-run off in Settings.

There is an Azerbaijani step-by-step guide in [docs/QUICKSTART.az.md](docs/QUICKSTART.az.md).

## Commands
| | |
|---|---|
| `npm run e2e:live` | read-only live run with a fictional profile in a temp dir (shows real jobs + scores) |
| `npm run dev -- run --dry-run` | one full run from the repo (uses your real data dir) |
| `npm run serve` | dashboard on http://127.0.0.1:4310 |
| `npm run dev -- cv` | analyse your CV now |
| `npm run dev -- kill on\|off` | global kill switch |
| `npm test` | unit, form-fixture and API tests |
| `npm run scan` | secret/PII scan of the whole repo |

## Safety
- The **kill switch** (dashboard toggle or the `data/KILL` file) is checked before every submit and send. There is also a **pause** setting, a **dry-run** setting, daily caps, a 60-day company cooldown, role dedupe, a blacklist (companies, keywords, countries) and an **audit log** of every action.
- **Prompt-injection hygiene**:
  - Job posts, emails and web pages are wrapped as untrusted data.
  - LLM output can never choose recipients, form URLs, caps or actions.
  - Screening answers can only come from your facts file.
- **Secrets** live only in the macOS Keychain. The app never logs them.
- The dashboard listens on `127.0.0.1` only, with Host-header checks, a CSRF header and a strict CSP.
- LinkedIn and Indeed are never scraped or automated. You can save links you found yourself.
- A pre-commit secret/PII scan (`.githooks/pre-commit`) blocks CVs, DBs, logs, tokens and your own name, email and phone.

See [docs/DECISIONS.md](docs/DECISIONS.md) for the architecture and trade-offs.

## Layout
```
src/
  sources/   job sources + ATS board discovery
  match/     rule + LLM scoring
  cv/        CV extraction, profile, analysis, feedback loop, cover letters
  apply/     Playwright ATS adapters + facts-only question answering
  outreach/  public careers-email discovery, compose, capped sending
  mail/      Gmail SMTP/IMAP, reply classification + tracking
  notify/    Telegram bot, macOS notifications, Azerbaijani summary
  run/       daily orchestrator
  server/    local dashboard API
  llm/       claude CLI client + prompt-injection helpers
web/         dashboard UI (Vite + React)
launchd/     launchd agent templates
scripts/     install, setup, secret scan, e2e
fixtures/    local copies of ATS forms + source payloads for tests
```

## License
MIT
