// Versioned migrations. Append only; never edit an applied migration.
export const MIGRATIONS: string[] = [
  /* 1 */ `
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    dry_run INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',      -- running | ok | error | killed | paused
    stats_json TEXT NOT NULL DEFAULT '{}',
    error TEXT
  );

  CREATE TABLE cv_versions (
    id INTEGER PRIMARY KEY,
    sha256 TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    text TEXT NOT NULL,
    profile_json TEXT,
    created_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE cv_reports (
    id INTEGER PRIMARY KEY,
    cv_version_id INTEGER NOT NULL REFERENCES cv_versions(id),
    run_id INTEGER REFERENCES runs(id),
    report_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE companies (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE,
    domain TEXT,
    careers_url TEXT,
    public_email TEXT,
    email_source_url TEXT,
    email_checked_at TEXT,
    last_applied_at TEXT,
    last_emailed_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE ats_boards (
    id INTEGER PRIMARY KEY,
    ats TEXT NOT NULL,
    slug TEXT NOT NULL,
    company TEXT,
    origin TEXT NOT NULL DEFAULT 'seed',          -- seed | discovered
    active INTEGER NOT NULL DEFAULT 1,
    failures INTEGER NOT NULL DEFAULT 0,
    last_fetched_at TEXT,
    UNIQUE (ats, slug)
  );

  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,                     -- source:sourceId
    dedupe_key TEXT NOT NULL,                     -- company_norm|role_norm
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    company_norm TEXT NOT NULL,
    role_norm TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    remote INTEGER,
    relocation INTEGER,
    description TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    apply_url TEXT,
    ats TEXT,
    company_url TEXT,
    ats_company TEXT,
    salary_min REAL,
    salary_max REAL,
    salary_currency TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    posted_at TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    first_run_id INTEGER REFERENCES runs(id),
    score INTEGER,
    score_rule INTEGER,
    score_llm INTEGER,
    score_reasons_json TEXT,
    eligible INTEGER,
    status TEXT NOT NULL DEFAULT 'new'            -- new | scored | below_threshold | ineligible | blacklisted | duplicate | applied | needs_founder | skipped
  );
  CREATE INDEX jobs_dedupe ON jobs(dedupe_key);
  CREATE INDEX jobs_company ON jobs(company_norm);
  CREATE INDEX jobs_score ON jobs(score);

  CREATE TABLE applications (
    id INTEGER PRIMARY KEY,
    job_id INTEGER REFERENCES jobs(id),
    company_norm TEXT NOT NULL,
    role_norm TEXT NOT NULL,
    cv_version_id INTEGER REFERENCES cv_versions(id),
    run_id INTEGER REFERENCES runs(id),
    method TEXT NOT NULL,                         -- ats | email
    status TEXT NOT NULL,                         -- see ApplicationStatus
    dry_run INTEGER NOT NULL DEFAULT 0,
    cover_letter TEXT,
    answers_json TEXT,
    screenshots_json TEXT NOT NULL DEFAULT '[]',
    needs_reason TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    submitted_at TEXT,
    updated_at TEXT NOT NULL,
    outcome TEXT,                                 -- interview | rejection | question | auto_ack | offer
    outcome_at TEXT
  );
  CREATE INDEX applications_company ON applications(company_norm, created_at);

  CREATE TABLE outreach (
    id INTEGER PRIMARY KEY,
    company_norm TEXT NOT NULL,
    job_id INTEGER REFERENCES jobs(id),
    application_id INTEGER REFERENCES applications(id),
    to_email TEXT NOT NULL,
    email_source_url TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    cv_version_id INTEGER REFERENCES cv_versions(id),
    run_id INTEGER REFERENCES runs(id),
    kind TEXT NOT NULL DEFAULT 'initial',         -- initial | followup
    parent_id INTEGER REFERENCES outreach(id),
    status TEXT NOT NULL,                         -- queued | sent | dry_run | bounced | replied | stopped | failed
    dry_run INTEGER NOT NULL DEFAULT 0,
    message_id TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL,
    error TEXT
  );
  CREATE INDEX outreach_company ON outreach(company_norm);

  CREATE TABLE emails (
    id INTEGER PRIMARY KEY,
    message_id TEXT NOT NULL UNIQUE,
    in_reply_to TEXT,
    from_addr TEXT NOT NULL,
    from_domain TEXT NOT NULL,
    subject TEXT NOT NULL,
    received_at TEXT NOT NULL,
    snippet TEXT NOT NULL,
    classification TEXT,                          -- interview | rejection | auto_ack | question | other | bounce
    confidence REAL,
    summary TEXT,
    application_id INTEGER REFERENCES applications(id),
    outreach_id INTEGER REFERENCES outreach(id),
    company_norm TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE suppression (
    id INTEGER PRIMARY KEY,
    value TEXT NOT NULL UNIQUE,                   -- email address or @domain
    reason TEXT NOT NULL,                         -- replied | bounced | opt_out | manual
    created_at TEXT NOT NULL
  );

  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL,
    run_id INTEGER,
    action TEXT NOT NULL,
    target TEXT,
    dry_run INTEGER NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX audit_ts ON audit(ts);

  CREATE TABLE manual_links (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  /* 2: token budget + content-hash caches */ `
  CREATE TABLE llm_usage (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL,
    day TEXT NOT NULL,                            -- local YYYY-MM-DD
    stage TEXT NOT NULL,                          -- scoring | profile | cv_review | cv_gaps | letter | email | reply | form_map | other
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    estimated INTEGER NOT NULL DEFAULT 0,         -- 1 = char/4 estimate (no usage in CLI output)
    ok INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX llm_usage_day ON llm_usage(day);
  ALTER TABLE jobs ADD COLUMN content_hash TEXT;
  CREATE INDEX jobs_content_hash ON jobs(content_hash);
  CREATE TABLE llm_cache (
    key TEXT PRIMARY KEY,                         -- e.g. score:<contentHash>:<profileHash>, letter:<company|role|cv>
    value TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  /* 3: recruiter / HR contacts per company (public sources + replies only) */ `
  CREATE TABLE contacts (
    id INTEGER PRIMARY KEY,
    company TEXT NOT NULL,
    company_norm TEXT NOT NULL,
    email TEXT NOT NULL,
    kind TEXT NOT NULL,                           -- role (jobs@, careers@) | person (named recruiter)
    source TEXT NOT NULL,                         -- job_text | ats_page | careers_page | reply
    source_url TEXT,
    found_at TEXT NOT NULL,
    last_followup_at TEXT,
    UNIQUE(company_norm, email)
  );
  CREATE INDEX contacts_company ON contacts(company_norm);
  `,
  /* 4: founder "no hand-offs". Parked only for unanswerable questions -> one retry with the answer-everything
        flow (application 'superseded', job back to 'scored'). Everything else parked (captcha, attestation,
        legal, form not found, ...) -> 'skipped' with the reason kept. Never a to-do queue. */ `
  UPDATE jobs SET status = 'scored' WHERE status = 'needs_founder' AND id IN (
    SELECT job_id FROM applications WHERE status = 'needs_founder' AND job_id IS NOT NULL AND needs_reason LIKE 'required question(s) not answerable%');
  UPDATE applications SET status = 'superseded' WHERE status = 'needs_founder' AND needs_reason LIKE 'required question(s) not answerable%';
  UPDATE applications SET status = 'skipped' WHERE status = 'needs_founder';
  UPDATE jobs SET status = 'skipped' WHERE status = 'needs_founder';
  `,
  /* 5: live run #5 ran with the LLM budget spent, so forms were skipped as "not answerable". Requeue every
        questions-only skip once more (application 'superseded', job back to 'scored'); captcha, attestation,
        legal and form-not-found skips stay skipped. */ `
  UPDATE jobs SET status = 'scored' WHERE status = 'skipped' AND id IN (
    SELECT job_id FROM applications WHERE status = 'skipped' AND job_id IS NOT NULL AND needs_reason LIKE 'required question(s) not answerable%');
  UPDATE applications SET status = 'superseded' WHERE status = 'skipped' AND needs_reason LIKE 'required question(s) not answerable%';
  `,
  /* 6: "unconfirmed" repair. Greenhouse forms stopped at an e-mailed security code and Ashby forms stayed on
        the filled page: none was confirmed. With a company e-mail about the application (ack, reply) it was
        received -> 'submitted'; otherwise requeue once (application 'superseded', job back to 'scored'). */ `
  UPDATE applications SET status = 'submitted' WHERE status = 'unconfirmed' AND dry_run = 0
    AND EXISTS (SELECT 1 FROM emails e WHERE e.application_id = applications.id AND e.classification IS NOT NULL AND e.classification <> 'bounce'
      AND lower(e.subject) NOT LIKE '%security code%' AND lower(e.subject) NOT LIKE '%verification code%');
  UPDATE applications SET outcome = NULL, outcome_at = NULL WHERE status = 'unconfirmed' AND outcome = 'auto_ack';
  UPDATE jobs SET status = 'scored' WHERE id IN (SELECT job_id FROM applications WHERE status = 'unconfirmed' AND job_id IS NOT NULL);
  UPDATE applications SET status = 'superseded' WHERE status = 'unconfirmed';
  `,
];
