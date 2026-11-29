import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyToJob, canAutoApply, resolveFormUrl } from "../../src/apply/index.js";
import { setKill } from "../../src/core/killswitch.js";
import { startFixtureServer, type FixtureServer } from "./fixtureServer.js";
import { FACTS, inputFor, jobFor, tempEnv } from "./helpers.js";

let srv: FixtureServer;
const env = tempEnv();
beforeAll(async () => { srv = await startFixtureServer(); });
afterAll(async () => { await srv.close(); });

type Ats = "greenhouse" | "lever" | "ashby" | "workable";
const url = (ats: Ats, name: string) => `${srv.base}/${ats}/${name}.html`;
const one = (fields: Record<string, string[]>, k: string) => fields[k]?.[0];
const last = () => srv.submissions[srv.submissions.length - 1];

describe.each(["greenhouse", "lever", "ashby", "workable"] as Ats[])("%s adapter", (ats) => {
  it("fills and submits the fixture form, detects the confirmation", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor(ats, url(ats, "form"))));
    expect(res.reason).toBeUndefined();
    expect(res.status).toBe("submitted");
    expect(res.unanswered).toEqual([]);
    expect(res.confirmationText).toMatch(/thank|submitted|received/i);
    expect(res.screenshots.length).toBeGreaterThanOrEqual(2);
    for (const s of res.screenshots) { expect(existsSync(s)).toBe(true); expect(s).toMatch(/\/1-[a-z-]+-\d+\.png$/); }
    expect(srv.submissions.length).toBe(before + 1);
    const { fields, files } = last();
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files[0].filename).toBe("cv.pdf");
    expect(files[0].content).toContain("%PDF");
    // nothing marketing-ish was ticked
    expect(fields.marketing).toBeUndefined();
    expect(fields["job_application[answers][question_1007]"]).toBeUndefined();
    ats === "greenhouse" && (() => {
      expect(one(fields, "job_application[first_name]")).toBe("Jane");
      expect(one(fields, "job_application[last_name]")).toBe("Doe");
      expect(one(fields, "job_application[email]")).toBe("jane.doe@example.com");
      expect(one(fields, "job_application[phone]")).toBe("+1 555 0100");
      expect(one(fields, "job_application[cover_letter_text]")).toContain("love to work at Acme");
      expect(one(fields, "job_application[answers][question_1001]")).toContain("linkedin.com/in/jane-doe-example");
      expect(one(fields, "job_application[answers][question_1002]")).toBe("0"); // US: needs sponsorship -> No
      expect(one(fields, "job_application[answers][question_1003]")).toBe("1"); // requires sponsorship -> Yes
      expect(one(fields, "job_application[answers][question_1004]")).toBe("LinkedIn");
      expect(one(fields, "job_application[answers][question_1005]")).toBe("Yes");
      expect(one(fields, "job_application[answers][question_1006]")).toBe("1"); // privacy consent
      expect(one(fields, "job_application[gender]")).toBe("3");
      expect(one(fields, "job_application[race]")).toBe("3");
      expect(one(fields, "job_application[veteran_status]")).toBe("2");
      expect(one(fields, "job_application[disability_status]")).toBe("2");
    })();
    ats === "lever" && (() => {
      expect(one(fields, "name")).toBe("Jane Doe");
      expect(one(fields, "email")).toBe("jane.doe@example.com");
      expect(one(fields, "phone")).toBe("+1 555 0100");
      expect(one(fields, "org")).toBe("Example Corp");
      expect(one(fields, "location")).toBe("Berlin, Germany");
      expect(one(fields, "urls[LinkedIn]")).toContain("linkedin.com");
      expect(one(fields, "urls[GitHub]")).toContain("github.com");
      expect(one(fields, "urls[Portfolio]")).toContain("jane-doe.example.com/work");
      expect(one(fields, "comments")).toContain("love to work at Acme");
      expect(one(fields, "cards[abc][field0]")).toBe("Yes"); // EU authorized
      expect(one(fields, "cards[def][field0]")).toBe("Yes"); // needs sponsorship
      expect(one(fields, "cards[ghi][field0]")).toBe("English, German");
      expect(one(fields, "eeo[gender]")).toBe("Decline to self-identify");
    })();
    ats === "ashby" && (() => {
      expect(one(fields, "_systemfield_name")).toBe("Jane Doe");
      expect(one(fields, "_systemfield_email")).toBe("jane.doe@example.com");
      expect(one(fields, "f_phone")).toBe("+1 555 0100");
      expect(one(fields, "f_linkedin")).toContain("linkedin.com");
      expect(one(fields, "f_why")).toContain("love to work at Acme");
      expect(one(fields, "f_uk_auth")).toBe("Yes");   // Yes/No buttons
      expect(one(fields, "f_sponsor")).toBe("Yes");
      expect(one(fields, "f_notice")).toBe("4 weeks");
    })();
    ats === "workable" && (() => {
      expect(one(fields, "firstname")).toBe("Jane");
      expect(one(fields, "lastname")).toBe("Doe");
      expect(one(fields, "email")).toBe("jane.doe@example.com");
      expect(one(fields, "phone")).toBe("+1 555 0100");
      expect(one(fields, "address")).toBe("Berlin, Germany");
      expect(one(fields, "cover_letter")).toContain("love to work at Acme");
      expect(one(fields, "QA_1")).toBe("Yes");           // Germany -> EU authorized
      expect(fields["QA_2[]"]).toEqual(["English", "German"]);
      expect(one(fields, "QA_3")).toBe("100000");
      expect(one(fields, "gdpr")).toBe("1");
    })();
  });

  it("dry run fills and screenshots but never POSTs", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor(ats, url(ats, "form"), 2), { dryRun: true }));
    expect(res.status).toBe("dry_run");
    expect(res.screenshots.some((s) => s.includes("-filled-"))).toBe(true);
    expect(Object.keys(res.answers).length).toBeGreaterThan(3);
    expect(srv.submissions.length).toBe(before);
  });

  it("a visible CAPTCHA -> needs_founder, no submit", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor(ats, url(ats, "captcha"), 3)));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/captcha/i);
    expect(srv.submissions.length).toBe(before);
  });

  it("a required unknown question -> needs_founder, no submit, listed in unanswered", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor(ats, url(ats, "unknown"), 4)));
    expect(res.status).toBe("needs_founder");
    expect(res.unanswered.join(" ")).toMatch(/favorite database/i);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("safety", () => {
  it("kill switch active -> nothing is submitted", async () => {
    setKill(true);
    try {
      const before = srv.submissions.length;
      const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "form"), 5)));
      expect(res.status).toBe("failed");
      expect(res.reason).toMatch(/kill|paused/i);
      expect(srv.submissions.length).toBe(before);
    } finally { setKill(false); }
  });

  it("dry run is still allowed under the kill switch (it never submits)", async () => {
    setKill(true);
    try {
      const res = await applyToJob(inputFor(env, jobFor("lever", url("lever", "form"), 6), { dryRun: true }));
      expect(res.status).toBe("dry_run");
    } finally { setKill(false); }
  });

  it("rejects a CV type the form does not accept", async () => {
    const exe = join(env.dir, "cv.exe");
    writeFileSync(exe, "x");
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("ashby", url("ashby", "form"), 7), { cvPath: exe }));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/not accepted/);
    expect(srv.submissions.length).toBe(before);
  });

  it("missing CV file fails early", async () => {
    const res = await applyToJob(inputFor(env, jobFor("ashby", url("ashby", "form"), 8), { cvPath: join(env.dir, "nope.pdf") }));
    expect(res.status).toBe("failed");
  });

  it("unsupported ATS -> needs_founder without launching a browser", async () => {
    const res = await applyToJob(inputFor(env, { ...jobFor("other", "https://example.com/jobs/1"), ats: "other" }));
    expect(res.status).toBe("needs_founder");
    expect(res.screenshots).toEqual([]);
  });

  it("login wall -> needs_founder, nothing posted", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", `${srv.base}/greenhouse/login.html`, 9)));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/login/i);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("post-submit and navigation guards", () => {
  it("no confirmation after clicking submit -> unconfirmed (not failed)", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "noconfirm"), 10), { timeoutMs: 2500 }));
    expect(res.status).toBe("unconfirmed");
    expect(res.reason).toMatch(/do not retry/);
    expect(srv.submissions.length).toBe(before + 1); // exactly one POST, never retried
  });

  it("CAPTCHA appearing after submit -> needs_founder", async () => {
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "captcha-after"), 11), { timeoutMs: 4000 }));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/after submit/);
  });

  it("redirect off the ATS host -> needs_founder, nothing posted", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "redirect"), 12), { timeoutMs: 4000 }));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/redirected off ATS host/);
    expect(srv.submissions.length).toBe(before);
  });

  it("a legal / background-check / certify checkbox is never auto-ticked", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "risky"), 13)));
    expect(res.status).toBe("needs_founder");
    expect(res.unanswered.join(" ")).toMatch(/background check/);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("TODO facts never reach a form", () => {
  it("a TODO value is not typed; a required field backed by TODO parks the application", async () => {
    const before = srv.submissions.length;
    const facts = { ...FACTS, phone: "TODO", linkedin: "TODO: confirm url" };
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "form"), 14), { facts, dryRun: true }));
    expect(res.status).toBe("needs_founder");
    expect(res.unanswered.join(" ")).toMatch(/LinkedIn/i);
    expect(JSON.stringify(res.answers)).not.toMatch(/TODO/);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("loopback is test-only", () => {
  it("a 127.0.0.1 applyUrl is refused without JOB_HUNTER_TEST_LOOPBACK", () => {
    const job = jobFor("greenhouse", url("greenhouse", "form"));
    expect(resolveFormUrl(job)).not.toBeNull();
    process.env.JOB_HUNTER_TEST_LOOPBACK = "0";
    try {
      expect(resolveFormUrl(job)).toBeNull();
      expect(canAutoApply(job)).toBe(false);
    } finally { process.env.JOB_HUNTER_TEST_LOOPBACK = "1"; }
  });
});

describe("resolveFormUrl / canAutoApply", () => {
  const j = (ats: any, applyUrl: string | null, atsCompany: string | null = null, url = applyUrl ?? "https://example.com") =>
    ({ id: 1, title: "t", company: "c", url, applyUrl, ats, atsCompany, description: "" });
  it("builds direct form urls", () => {
    expect(resolveFormUrl(j("greenhouse", "https://boards.greenhouse.io/acme/jobs/123456"))).toBe("https://job-boards.greenhouse.io/acme/jobs/123456");
    expect(resolveFormUrl(j("greenhouse", "https://boards.greenhouse.io/embed/job_app?for=acme&token=987"))).toBe("https://job-boards.greenhouse.io/acme/jobs/987");
    expect(resolveFormUrl(j("greenhouse", null, "acme", "https://acme.com/careers?gh_jid=555"))).toBe("https://job-boards.greenhouse.io/embed/job_app?for=acme&token=555");
    expect(resolveFormUrl(j("lever", "https://jobs.lever.co/acme/0a1b2c3d-1111-2222-3333-444455556666"))).toBe("https://jobs.lever.co/acme/0a1b2c3d-1111-2222-3333-444455556666/apply");
    expect(resolveFormUrl(j("lever", "https://jobs.lever.co/acme/0a1b2c3d-1111-2222-3333-444455556666/apply"))).toBe("https://jobs.lever.co/acme/0a1b2c3d-1111-2222-3333-444455556666/apply");
    expect(resolveFormUrl(j("ashby", "https://jobs.ashbyhq.com/acme/0a1b2c3d-1111-2222-3333-444455556666"))).toBe("https://jobs.ashbyhq.com/acme/0a1b2c3d-1111-2222-3333-444455556666/application");
    expect(resolveFormUrl(j("workable", "https://apply.workable.com/acme/j/ABC123DEF4/"))).toBe("https://apply.workable.com/acme/j/ABC123DEF4/apply/");
  });
  it("refuses arbitrary hosts and unsupported ATS", () => {
    expect(resolveFormUrl(j("greenhouse", "https://evil.example.com/acme/jobs/123"))).toBeNull();
    expect(resolveFormUrl(j("lever", "https://evil.example.com/acme/0a1b2c3d-1111-2222-3333-444455556666"))).toBeNull();
    expect(canAutoApply(j("smartrecruiters", "https://jobs.smartrecruiters.com/acme/1"))).toBe(false);
    expect(canAutoApply(j("greenhouse", "https://boards.greenhouse.io/acme/jobs/1"))).toBe(true);
    expect(canAutoApply(j(null, "https://boards.greenhouse.io/acme/jobs/1"))).toBe(false);
  });
});

describe("2026 ATS markup (regressions from the first live run)", () => {
  it("Greenhouse job-boards: react-select comboboxes + aria-hidden shims + 'Attach' resume + JS submit", async () => {
    const before = srv.submissions.length;
    const t0 = Date.now();
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "jobboards"), 21)));
    expect(res.reason).toBeUndefined();
    expect(res.status).toBe("submitted");
    expect(res.unanswered).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(30_000); // no 30s field timeouts
    expect(srv.submissions.length).toBe(before + 1);
    const { fields, files } = last();
    expect(one(fields, "job_application[first_name]")).toBe("Jane");
    expect(one(fields, "job_application[last_name]")).toBe("Doe");
    expect(one(fields, "job_application[email]")).toBe("jane.doe@example.com");
    expect(one(fields, "job_application[answers][question_2001]")).toBe("Yes"); // requires sponsorship
    expect(one(fields, "job_application[answers][question_2002]")).toBe("Yes"); // willing to relocate
    expect(one(fields, "job_application[answers][question_2003]")).toContain("love to work at Acme");
    expect(files[0]?.filename).toBe("cv.pdf");
    // the resume field is reported by its group label, not "Attach"
    expect(Object.keys(res.answers).join(" ")).toMatch(/Resume\/CV/);
  });

  it("Ashby without <form>: finds the field container, skips the autofill parser, clicks a typeless submit", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("ashby", url("ashby", "noform"), 22)));
    expect(res.reason).toBeUndefined();
    expect(res.status).toBe("submitted");
    expect(srv.submissions.length).toBe(before + 1);
    const { fields, files } = last();
    expect(one(fields, "_systemfield_name")).toBe("Jane Doe");
    expect(one(fields, "_systemfield_email")).toBe("jane.doe@example.com");
    expect(one(fields, "f_sponsor")).toBe("Yes");
    expect(fields.autofill).toBeUndefined();
    expect(files[0]?.field).toBe("_systemfield_resume");
  });

  it("the cover letter is written lazily, only when a required field needs it", async () => {
    let calls = 0;
    const provider = async () => { calls++; return "Dear team, I would love to work at Acme."; };
    const r1 = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "jobboards"), 23), { dryRun: true, coverLetter: "", coverLetterProvider: provider }));
    expect(r1.status).toBe("dry_run");
    expect(calls).toBe(1); // "Why Acme?" is required
    expect(r1.coverLetterUsed).toContain("love to work at Acme");
  });

  it("an application that overruns its time budget parks as needs_founder without submitting", async () => {
    const before = srv.submissions.length;
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "jobboards"), 24), { budgetMs: 1 }));
    expect(res.status).toBe("needs_founder");
    expect(res.reason).toMatch(/time budget/);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("founder: answer everything (essays, defaults), skip only what cannot be true", () => {
  const answerer = (calls: { n: number }) => async (items: import("../../src/apply/answerer.js").OpenItem[]) => {
    calls.n++;
    return items.map((it) => it.kind === "essay"
      ? { kind: "text" as const, value: it.q.label.startsWith("Why") ? "Acme builds developer tools, and I build them too." : "I led the E-Qanun.ai platform from design to production." }
      : it.kind === "choice" ? { kind: "option" as const, option: "No" } : null);
  };
  it("required essays and choice questions are answered in one call and the form is submitted", async () => {
    const before = srv.submissions.length;
    const calls = { n: 0 };
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "essays"), 31), { openAnswerer: answerer(calls) }));
    expect(res.reason).toBeUndefined();
    expect(res.status).toBe("submitted");
    expect(calls.n).toBe(1);
    const { fields } = last();
    expect(srv.submissions.length).toBe(before + 1);
    expect(one(fields, "q_why")).toContain("Acme builds developer tools");
    expect(one(fields, "q_why")).not.toContain("Dear team"); // a question gets an answer, not the cover letter
    expect(one(fields, "q_system")).toContain("E-Qanun.ai");
    expect(one(fields, "q_interviewed")).toBe("No");
  });
  it("an attestation that would be false (no AI / own words) stops the application before any LLM call", async () => {
    const before = srv.submissions.length;
    const calls = { n: 0 };
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "attestation"), 32), { openAnswerer: answerer(calls) }));
    expect(res.status).toBe("needs_founder"); // mapped to 'skipped' by the daily run
    expect(res.reason).toMatch(/false attestation/);
    expect(calls.n).toBe(0);
    expect(srv.submissions.length).toBe(before);
  });
});

describe("Greenhouse e-mailed security code step (human relay, never read from the mailbox)", () => {
  it("relay returns the code: boxes are filled, the form is submitted and confirmed", async () => {
    const before = srv.submissions.length;
    const asked: string[] = [];
    const res = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "verify"), 41), { verificationRelay: async (j) => { asked.push(`${j.company} - ${j.title}`); return "AB12 CD34"; } }));
    expect(res.reason).toBeUndefined();
    expect(res.status).toBe("submitted");
    expect(asked).toEqual(["Acme - Senior Engineer"]);
    expect(srv.submissions.length).toBe(before + 1);
    expect(one(last().fields, "security_code")).toBe("AB12CD34");
  });
  it("no code in time (or no relay): nothing is posted, reason 'email verification not completed'", async () => {
    const before = srv.submissions.length;
    const r1 = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "verify"), 42), { verificationRelay: async () => null }));
    expect(r1.status).toBe("needs_founder");
    expect(r1.reason).toBe("email verification not completed");
    const r2 = await applyToJob(inputFor(env, jobFor("greenhouse", url("greenhouse", "verify"), 43)));
    expect(r2.reason).toBe("email verification not completed");
    expect(srv.submissions.length).toBe(before);
  });
});
