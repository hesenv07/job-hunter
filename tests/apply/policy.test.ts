import { describe, expect, it } from "vitest";
import { answerQuestion, type AnswerJob, type Question } from "../../src/apply/questions.js";
import { MARKET_SALARY, detectCountry, noDashes, onsiteEstimate } from "../../src/apply/marketSalary.js";
import type { ProfileFacts } from "../../src/types.js";
import { FACTS } from "./helpers.js";

const STRAT = { remote_text: "USD 3,500 – 4,500 per month", remote_monthly_usd: 4000, remote_annual_usd: 48000, onsite_multiplier: 1.5, onsite_floor_usd_year: 54000 };
const F: ProfileFacts = { ...FACTS, answers: {}, salary_strategy: STRAT, how_did_you_hear: "auto" };
const q = (label: string, over: Partial<Question> = {}): Question => ({ label, kind: "text", required: true, ...over });
const run = (label: string, over: Partial<Question> = {}, facts: ProfileFacts = F, job?: AnswerJob) =>
  answerQuestion(q(label, over), { facts, coverLetter: "CL", job });
const text = (value: string) => ({ kind: "text", value });
const opt = (option: string) => ({ kind: "option", option });
const REMOTE: AnswerJob = { remote: true, location: "Remote", source: "remotive" };

describe("salary strategy: remote", () => {
  it("text -> remote_text (no en/em dash), monthly number, annual number", async () => {
    const a = await run("Salary expectations", {}, F, REMOTE);
    expect(a).toEqual(text("USD 3,500 to 4,500 per month"));
    expect(JSON.stringify(a)).not.toMatch(/[–—]/);
    expect(await run("Expected monthly salary (USD)", { inputType: "number" }, F, REMOTE)).toEqual(text("4000"));
    expect(await run("Expected annual salary", { inputType: "number" }, F, REMOTE)).toEqual(text("48000"));
  });
  it("label saying remote counts even without job context; converts to a named currency", async () => {
    expect(await run("Remote salary expectations")).toEqual(text("USD 3,500 to 4,500 per month"));
    const eur = await run("Expected annual salary in EUR", { inputType: "number" }, F, REMOTE);
    expect(eur).toEqual(text(String(Math.round(48000 / 1.08))));
  });
});

describe("salary strategy: onsite / relocation", () => {
  it("posted range -> its upper bound in posting currency, never above", async () => {
    const job: AnswerJob = { remote: false, location: "Berlin, Germany", salaryMin: 70000, salaryMax: 95000, salaryCurrency: "EUR" };
    expect(await run("Expected annual salary", { inputType: "number" }, F, job)).toEqual(text("95000"));
    expect(await run("Salary expectations", {}, F, job)).toEqual(text("95,000 EUR per year"));
    expect(await run("Expected monthly salary", { inputType: "number" }, F, job)).toEqual(text(String(Math.round(95000 / 12))));
    const gbp = await run("Expected annual salary in GBP", { inputType: "number" }, F, job);
    expect(Number((gbp as { value: string }).value)).toBeLessThanOrEqual(Math.floor((95000 * 1.08) / 1.27));
  });
  it("no posted range -> market x 1.5 with a USD 54k floor in local currency", async () => {
    const de: AnswerJob = { remote: false, location: "Berlin, Germany" };
    expect(await run("Expected annual salary", { inputType: "number" }, F, de)).toEqual(text("120000")); // 80k x 1.5
    // Portugal 45k x 1.5 = 67.5k EUR, floor 54k USD = 50k EUR -> market wins
    expect(await run("Expected annual salary", { inputType: "number" }, F, { remote: false, location: "Lisbon, Portugal" })).toEqual(text("67500"));
    // a low multiplier makes the floor bind: 80k x 0.5 = 40k EUR < 54k USD (50k EUR)
    const low = { ...F, salary_strategy: { ...STRAT, onsite_multiplier: 0.5 } };
    expect(await run("Expected annual salary", { inputType: "number" }, low, de)).toEqual(text("50000"));
    // unknown country -> default table (85k USD x 1.5 = 127.5k, rounded to 3 significant digits)
    expect(await run("Expected annual salary", { inputType: "number" }, F, { remote: null, location: "Atlantis" })).toEqual(text("128000"));
  });
  it("falls back to salary_expectations without a job or strategy", async () => {
    const f = { ...FACTS, answers: {}, salary_strategy: undefined };
    expect(await run("Salary expectations", {}, f, { remote: true })).toEqual(text("90,000 EUR per year"));
    expect(await run("Salary expectations", {}, { ...F })).toEqual(text("90,000 EUR per year"));
  });
});

describe("marketSalary", () => {
  it("covers the required countries and detects them", () => {
    for (const c of ["US", "CA", "UK", "IE", "DE", "NL", "FR", "ES", "PT", "IT", "PL", "CZ", "SE", "NO", "DK", "FI", "CH", "AT", "BE", "EE", "LT", "LV", "AE", "SA", "QA", "TR", "IL", "SG", "JP", "AU", "NZ"]) expect(MARKET_SALARY[c], c).toBeDefined();
    expect(detectCountry("Berlin, Germany")).toBe("DE");
    expect(detectCountry("London, United Kingdom")).toBe("UK");
    expect(detectCountry("Austin, TX")).toBe("US");
    expect(detectCountry("Dubai")).toBe("AE");
    expect(detectCountry("Remote")).toBeNull();
    expect(onsiteEstimate({ location: "Tokyo, Japan" })).toEqual({ amount: 13_500_000, currency: "JPY", basis: "market" });
  });
  it("noDashes", () => {
    expect(noDashes("3,500–4,500")).toBe("3,500 to 4,500");
    expect(noDashes("a — b")).toBe("a - b");
  });
});

describe("consent_policy: arbitration / terms", () => {
  const cb = (label: string, pol: ProfileFacts["consent_policy"]) =>
    answerQuestion({ label, kind: "checkbox", required: true }, { facts: { ...F, consent_policy: pol }, coverLetter: "x" });
  it("default and founder: never ticked", async () => {
    for (const pol of [undefined, { arbitration: "founder" as const, terms_acknowledgement: "founder" as const }]) {
      expect(await cb("I agree to binding arbitration and a class action waiver", pol)).toBeNull();
      expect(await cb("I acknowledge the Terms of Service", pol)).toBeNull();
      expect(await cb("I agree to the terms and conditions", pol)).toBeNull();
    }
  });
  it("accept: ticks arbitration / class waiver / terms boxes", async () => {
    const pol = { arbitration: "accept" as const, terms_acknowledgement: "accept" as const };
    expect(await cb("I agree to binding arbitration", pol)).toEqual({ kind: "check", checked: true });
    expect(await cb("I waive my right to a jury trial and class action", pol)).toEqual({ kind: "check", checked: true });
    expect(await cb("I acknowledge the Terms of Service", pol)).toEqual({ kind: "check", checked: true });
    expect(await cb("I agree to the terms and conditions", pol)).toEqual({ kind: "check", checked: true });
  });
  it("accept is split: arbitration alone does not allow terms", async () => {
    expect(await cb("I acknowledge the Terms of Service", { arbitration: "accept" })).toBeNull();
    expect(await cb("I agree to arbitration", { terms_acknowledgement: "accept" })).toBeNull();
  });
  it("accept still never ticks fees, non-compete, NDA, non-solicit, indemnity, accounts, marketing", async () => {
    const pol = { arbitration: "accept" as const, terms_acknowledgement: "accept" as const, certify_truthful: "yes" as const };
    for (const l of [
      "I agree to pay a processing fee", "I agree to the payment terms", "I agree to a non-compete", "I agree to sign an NDA",
      "I agree to the non-solicitation terms", "I agree to indemnify the company", "Create an account and password to continue",
      "I agree to a subscription", "I agree to the terms and receive marketing emails",
    ]) expect(await cb(l, pol), l).not.toEqual({ kind: "check", checked: true });
  });
  it("accept with certify wording needs certify_truthful yes", async () => {
    expect(await cb("I certify the information is accurate and agree to the terms", { terms_acknowledgement: "accept" })).toBeNull();
    expect(await cb("I certify the information is accurate and agree to the terms", { terms_acknowledgement: "accept", certify_truthful: "yes" })).toEqual({ kind: "check", checked: true });
  });
  it("yes/no arbitration question follows the policy", async () => {
    const f = { ...F, consent_policy: { arbitration: "accept" as const } };
    expect(await answerQuestion({ label: "Do you agree to resolve disputes through binding arbitration?", kind: "radio", required: true, options: ["Yes", "No"] }, { facts: f, coverLetter: "" })).toEqual(opt("Yes"));
    expect(await answerQuestion({ label: "Do you agree to resolve disputes through binding arbitration?", kind: "radio", required: true, options: ["Yes", "No"] }, { facts: F, coverLetter: "" })).toBeNull();
  });
});

describe("how did you hear: auto", () => {
  const sel = (opts: string[]) => ({ kind: "select" as const, options: ["Select", ...opts] });
  it("ATS-board source -> company careers page; otherwise job board", async () => {
    const opts = ["LinkedIn", "Company website", "Job board", "Other"];
    expect(await run("How did you hear about us?", sel(opts), F, { source: "greenhouse" })).toEqual(opt("Company website"));
    expect(await run("How did you hear about us?", sel(opts), F, { source: "remotive" })).toEqual(opt("Job board"));
    expect(await run("How did you hear about us?", {}, F, { source: "lever" })).toEqual(text("Company careers page"));
    expect(await run("How did you hear about us?", {}, F, { source: "hn" })).toEqual(text("Job board"));
    expect(await run("How did you hear about us?", sel(["LinkedIn", "Friend", "Other"]), F, { source: "remotive" })).toEqual(opt("Other"));
  });
  it("fixed text still works", async () => {
    expect(await run("How did you hear about us?", sel(["LinkedIn", "Other"]), { ...F, how_did_you_hear: "LinkedIn" }, { source: "lever" })).toEqual(opt("LinkedIn"));
  });
});

describe("relocation assistance, previous employer, employment types", () => {
  const YN = { kind: "radio" as const, options: ["Yes", "No"] };
  it("relocation assistance false -> No; note for free text", async () => {
    const f = { ...F, relocation_assistance_needed: false, relocation_assistance_note: "Would appreciate it, but not required" };
    expect(await run("Do you need relocation assistance?", YN, f)).toEqual(opt("No"));
    expect(await run("Relocation assistance", { kind: "textarea" }, f)).toEqual(text("Would appreciate it, but not required"));
    expect(await run("Relocation assistance", {}, { ...f, relocation_assistance_note: undefined })).toEqual(text("No"));
  });
  it("previously_employed_at [] -> No", async () => {
    expect(await run("Have you previously worked for this company?", YN, { ...F, previously_employed_at: [] })).toEqual(opt("No"));
  });
  it("part-time question -> No when not in employment_types", async () => {
    const f = { ...F, employment_types: ["full-time", "contract"] };
    expect(await run("Are you looking for part-time work?", YN, f)).toEqual(opt("No"));
    expect(await run("Are you looking for full-time work?", YN, f)).toEqual(opt("Yes"));
  });
});
