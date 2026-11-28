import { describe, expect, it } from "vitest";
import { answerQuestion, type Question } from "../../src/apply/questions.js";
import type { ProfileFacts } from "../../src/types.js";
import { FACTS } from "./helpers.js";

const F: ProfileFacts = {
  ...FACTS,
  current_city: "Berlin", current_country: "Germany",
  citizenship: ["Azerbaijan"],
  skill_years: { typescript: 6, "react.js": 5, "node": 7 },
  work_authorization: { EU: "authorized - Blue Card", UK: "needs sponsorship", US: "needs sponsorship", CA: "needs sponsorship", other: "needs sponsorship" },
  willing_to_relocate: true, relocation_regions: ["Germany", "Netherlands"], relocation_assistance_needed: true,
  remote_timezone_overlap: "UTC+4, overlaps 09:00-17:00 CET",
  salary_expectations: { remote_monthly_usd: 7000, eu_annual_eur: 90000, uk_annual_gbp: 75000, us_annual_usd: 110000, other: "Open to discuss" },
  employment_types: ["full-time", "contract", "B2B"],
  languages: [{ language: "English", level: "Fluent" }, { language: "German", level: "Basic (A2)" }, "Azerbaijani"],
  education: [{ degree: "Master's", field: "Computer Science", school: "Example University", year: 2018 }],
  eeo: { gender: "Decline to self-identify" },
  referral: null, previously_employed_at: ["Old Company Ltd"], over_18: true, background_check_ok: true,
  security_clearance: "none", travel_max_percent: 10,
  consent_policy: { privacy_data_processing: true, marketing: false, arbitration: "founder", certify_truthful: "founder" },
};
const ctx = (facts: ProfileFacts = F, company?: string) => ({ facts, coverLetter: "CL", company });
const q = (label: string, over: Partial<Question> = {}): Question => ({ label, kind: "text", required: true, ...over });
const YN = { kind: "radio" as const, options: ["Yes", "No"] };
const ans = (label: string, over: Partial<Question> = {}, c = ctx()) => answerQuestion(q(label, over), c);
const text = (value: string) => ({ kind: "text", value });
const opt = (option: string) => ({ kind: "option", option });

describe("skill years", () => {
  it("answers per skill incl. aliases", async () => {
    expect(await ans("How many years of experience do you have with TypeScript?", { inputType: "number" })).toEqual(text("6"));
    expect(await ans("Years of experience with React?")).toEqual(text("5"));
    expect(await ans("Years of experience with ReactJS")).toEqual(text("5"));
    expect(await ans("Years of experience with Node.js")).toEqual(text("7"));
    expect(await ans("How many years have you used TS?")).toEqual(text("6"));
  });
  it("unknown skill is unanswered, never total years", async () => {
    expect(await ans("How many years of experience do you have with Kubernetes?")).toBeNull();
    expect(await ans("Years of professional experience")).toEqual(text("8"));
  });
});

describe("salary by currency / period", () => {
  it("picks the matching field", async () => {
    expect(await ans("Expected annual salary (EUR)")).toEqual(text("90000"));
    expect(await ans("Expected annual salary in €")).toEqual(text("90000"));
    expect(await ans("Salary expectations (GBP)")).toEqual(text("75000"));
    expect(await ans("Salary expectations in £")).toEqual(text("75000"));
    expect(await ans("Expected annual salary in USD")).toEqual(text("110000"));
    expect(await ans("Expected monthly salary (USD)")).toEqual(text("7000"));
    expect(await ans("What is your remote monthly compensation expectation?")).toEqual(text("7000"));
    expect(await ans("Salary expectations for the UK")).toEqual(text("75000"));
  });
  it("does not convert between currencies; legacy fields still work", async () => {
    const f = { ...F, salary_expectations: { eu_annual_eur: 90000 } };
    expect(await ans("Expected salary in GBP", {}, ctx(f))).toBeNull();
    expect(await ans("Salary expectations", {}, ctx(f))).toEqual(text("90,000 EUR per year"));
    expect(await ans("Salary expectations", { inputType: "number" }, ctx(f))).toEqual(text("100000"));
  });
});

describe("misc facts", () => {
  it("employment type", async () => {
    expect(await ans("Are you open to B2B contract work?", YN)).toEqual(opt("Yes"));
    expect(await ans("Are you open to part-time work?", YN)).toEqual(opt("No"));
    expect(await ans("Preferred employment type", { kind: "select", options: ["Full-time", "Contract", "Intern"] })).toEqual(opt("Full-time"));
    expect(await ans("What employment types are you looking for?")).toEqual(text("full-time, contract, B2B"));
  });
  it("over 18, background check, clearance, travel", async () => {
    expect(await ans("Are you over 18 years of age?", YN)).toEqual(opt("Yes"));
    expect(await ans("Are you willing to undergo a background check?", YN)).toEqual(opt("Yes"));
    expect(await ans("Are you willing to undergo a background check?", YN, ctx({ ...F, background_check_ok: undefined }))).toBeNull();
    expect(await ans("Do you hold an active security clearance?", YN, ctx({ ...F, answers: {} }))).toEqual(opt("No"));
    expect(await ans("Security clearance level", {}, ctx({ ...F, answers: {} }))).toEqual(text("none"));
    expect(await ans("Are you willing to travel?", YN, ctx({ ...F, answers: {} }))).toEqual(opt("Yes"));
    expect(await ans("What percentage of travel are you comfortable with?", { inputType: "number" })).toEqual(text("10"));
    expect(await ans("How much are you willing to travel?", { kind: "select", options: ["None", "0-25%", "25-50%"] })).toEqual(opt("0-25%"));
  });
  it("referral and previous employment", async () => {
    expect(await ans("Were you referred by a current employee?", YN)).toEqual(opt("No"));
    expect(await ans("Referrer name")).toBeNull();
    expect(await ans("Referrer name", {}, ctx({ ...F, referral: "John Roe" }))).toEqual(text("John Roe"));
    expect(await ans("Have you previously worked at Stripe?", YN, ctx(F, "Stripe"))).toEqual(opt("No"));
    expect(await ans("Have you previously worked at Old Company?", YN, ctx(F, "Old Company"))).toEqual(opt("Yes"));
    expect(await ans("Have you previously worked at Stripe?", YN, ctx(F))).toBeNull(); // company unknown
    expect(await ans("Have you ever been employed by us?", YN, ctx({ ...F, previously_employed_at: [] }))).toEqual(opt("No"));
  });
  it("citizenship, timezone, city/country", async () => {
    expect(await ans("Country of citizenship")).toEqual(text("Azerbaijan"));
    expect(await ans("Are you a citizen of the United States?", YN)).toEqual(opt("No"));
    expect(await ans("Are you a citizen of Azerbaijan?", YN)).toEqual(opt("Yes"));
    expect(await ans("What time zone are you in and what overlap can you offer?")).toEqual(text("UTC+4, overlaps 09:00-17:00 CET"));
    expect(await ans("City")).toEqual(text("Berlin"));
    expect(await ans("Country", { kind: "select", options: ["France", "Germany"] })).toEqual(opt("Germany"));
  });
  it("work authorization: CA key and 'other' fallback", async () => {
    expect(await ans("Are you legally authorized to work in Canada?", YN)).toEqual(opt("No"));
    expect(await ans("Are you legally authorized to work in Australia?", YN)).toEqual(opt("No"));
  });
});

describe("relocation", () => {
  it("regions and assistance", async () => {
    expect(await ans("Are you willing to relocate to Germany?", YN)).toEqual(opt("Yes"));
    expect(await ans("Are you willing to relocate to Spain?", YN)).toEqual(opt("No"));
    expect(await ans("Are you willing to relocate to Berlin?", YN)).toBeNull(); // unrecognised place: cannot tell
    expect(await ans("Are you willing to relocate?", YN)).toEqual(opt("Yes"));
    expect(await ans("Are you willing to relocate to Spain?", YN, ctx({ ...F, relocation_regions: [] }))).toEqual(opt("Yes"));
    expect(await ans("Will you need relocation assistance?", YN)).toEqual(opt("Yes"));
    expect(await ans("Will you need relocation assistance?", YN, ctx({ ...F, relocation_assistance_needed: false }))).toEqual(opt("No"));
  });
});

describe("languages and education", () => {
  it("proficiency levels", async () => {
    expect(await ans("What is your English proficiency?", { kind: "select", options: ["Basic", "Conversational", "Fluent", "Native"] })).toEqual(opt("Fluent"));
    expect(await ans("German level")).toEqual(text("Basic (A2)"));
    expect(await ans("Are you fluent in English?", YN)).toEqual(opt("Yes"));
    expect(await ans("Do you speak German?", YN)).toEqual(opt("No")); // basic level is not fluent/working
    expect(await ans("Which languages do you speak?", { kind: "checkboxgroup", options: ["English", "German", "French", "Azerbaijani"] })).toEqual({ kind: "options", options: ["English", "German", "Azerbaijani"] });
  });
  it("education", async () => {
    expect(await ans("Highest level of education", { kind: "select", options: ["Bachelor's Degree", "Master's Degree", "PhD"] })).toEqual(opt("Master's Degree"));
    expect(await ans("Field of study")).toEqual(text("Computer Science"));
    expect(await ans("School / University")).toEqual(text("Example University"));
    expect(await ans("Graduation year", { inputType: "number" })).toEqual(text("2018"));
    expect(await ans("Field of study", {}, ctx({ ...F, education: ["Master's"] }))).toBeNull();
  });
});

describe("EEO per field and consent policy", () => {
  const sel = (opts: string[]) => ({ kind: "select" as const, options: ["Select", ...opts] });
  it("uses the per-field value, else eeo_default, else decline", async () => {
    const f = { ...F, eeo: { gender: "Female" }, eeo_default: "Decline to self-identify" };
    expect(await ans("Gender", sel(["Male", "Female", "Decline to self-identify"]), ctx(f))).toEqual(opt("Female"));
    expect(await ans("Race", sel(["Asian", "Decline to self-identify"]), ctx(f))).toEqual(opt("Decline to self-identify"));
    expect(await ans("Veteran status", sel(["Veteran", "I don't wish to answer"]), ctx({ ...F, eeo: undefined, eeo_default: undefined }))).toEqual(opt("I don't wish to answer"));
  });
  it("certify_truthful gates 'I certify' boxes; arbitration never", async () => {
    const cb = (label: string, f: ProfileFacts) => answerQuestion({ label, kind: "checkbox", required: true }, ctx(f));
    expect(await cb("I certify that the information provided is accurate", F)).toBeNull();
    const yes = { ...F, consent_policy: { ...F.consent_policy, certify_truthful: "yes" as const } };
    expect(await cb("I certify that the information provided is accurate", yes)).toEqual({ kind: "check", checked: true });
    expect(await cb("I certify the information is true and I agree to the terms of use", yes)).toBeNull();
    expect(await cb("I agree to binding arbitration", yes)).toBeNull();
    expect(await cb("I agree to a background check at my own cost", yes)).toBeNull();
  });
  it("privacy_data_processing: false stops ticking privacy boxes; marketing stays unticked", async () => {
    const cb = (label: string, f: ProfileFacts) => answerQuestion({ label, kind: "checkbox", required: false }, ctx(f));
    expect(await cb("I consent to the processing of my personal data for this application", F)).toEqual({ kind: "check", checked: true });
    expect(await cb("I consent to the processing of my personal data for this application", { ...F, consent_policy: { privacy_data_processing: false } })).toBeNull();
    expect(await cb("Subscribe to the newsletter", { ...F, consent_policy: { marketing: true } })).toEqual({ kind: "check", checked: false });
  });
});

describe("TODO facts are missing facts", () => {
  it("never answer from a TODO value", async () => {
    const f = { ...F, phone: "TODO", linkedin: "TODO: add", skill_years: { react: 5 }, salary_expectations: { eu_annual_eur: "TODO" }, languages: ["TODO", "English"] } as ProfileFacts;
    expect(await ans("Phone number", {}, ctx(f))).toBeNull();
    expect(await ans("LinkedIn Profile", {}, ctx(f))).toBeNull();
    expect(await ans("Expected annual salary (EUR)", {}, ctx(f))).toBeNull();
    expect(await ans("Which languages do you speak?", {}, ctx(f))).toEqual(text("English"));
    expect(await ans("Years of experience with React?", {}, ctx(f))).toEqual(text("5"));
  });
});
