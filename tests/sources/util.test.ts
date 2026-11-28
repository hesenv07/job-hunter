import { describe, expect, it } from "vitest";
import { detectRelocation, detectRemote, parseSalaryText, annualise, matchesTerms, keepAtsJob, htmlToText } from "../../src/sources/util.js";
import { makeJob } from "../../src/sources/util.js";

describe("detectRelocation", () => {
  it("finds positive mentions", () => {
    expect(detectRelocation("We offer relocation assistance")).toBe(true);
    expect(detectRelocation("Visa sponsorship available for the right candidate")).toBe(true);
    expect(detectRelocation("we can sponsor your work permit")).toBe(true);
    expect(detectRelocation("Blue Card support")).toBe(true);
  });
  it("detects explicit negatives", () => {
    expect(detectRelocation("Unfortunately we cannot offer visa sponsorship")).toBe(false);
    expect(detectRelocation("No relocation provided")).toBe(false);
    expect(detectRelocation("We do not sponsor visas")).toBe(false);
  });
  it("returns null when nothing is said", () => {
    expect(detectRelocation("Build great software")).toBeNull();
    expect(detectRelocation(null, undefined, "")).toBeNull();
  });
});

describe("detectRemote", () => {
  it("uses location and title first", () => {
    expect(detectRemote("Remote - EU", "Engineer")).toBe(true);
    expect(detectRemote("Anywhere", "Engineer")).toBe(true);
    expect(detectRemote("Berlin", "Engineer (Remote)")).toBe(true);
  });
  it("uses clear description phrases", () => {
    expect(detectRemote("Berlin", "Engineer", "This is a fully remote role")).toBe(true);
    expect(detectRemote("Berlin", "Engineer", "Our team works remotely across Europe")).toBe(true);
  });
  it("does not guess", () => {
    expect(detectRemote("Berlin", "Engineer", "Come to our office")).toBeNull();
    expect(detectRemote("Berlin", "Engineer", "This is not remote, onsite only")).toBeNull();
  });
});

describe("parseSalaryText", () => {
  it("parses ranges with symbols and separators", () => {
    expect(parseSalaryText("$80,000 - $120,000")).toEqual({ min: 80000, max: 120000, currency: "USD" });
    expect(parseSalaryText("€60.000 – €80.000")).toEqual({ min: 60000, max: 80000, currency: "EUR" });
    expect(parseSalaryText("£50k-70k")).toEqual({ min: 50000, max: 70000, currency: "GBP" });
    expect(parseSalaryText("USD 100000 per year")).toEqual({ min: 100000, max: null, currency: "USD" });
  });
  it("annualises hourly and monthly", () => {
    expect(parseSalaryText("$50 per hour").min).toBe(104000);
    expect(parseSalaryText("€5000/month").min).toBe(60000);
  });
  it("ignores empty or non-salary text", () => {
    expect(parseSalaryText("")).toEqual({ min: null, max: null, currency: null });
    expect(parseSalaryText("competitive")).toEqual({ min: null, max: null, currency: null });
  });
  it("annualise helper", () => {
    expect(annualise(60, "hourly")).toBe(124800);
    expect(annualise(8000, "monthly")).toBe(96000);
    expect(annualise(NaN, "year")).toBeNull();
    expect(annualise(0, "year")).toBeNull();
  });
});

describe("text helpers", () => {
  it("decodes escaped HTML and hex entities", () => {
    expect(htmlToText("&lt;p&gt;Hello &amp;amp; world&lt;/p&gt;")).toContain("Hello & world");
    expect(htmlToText("<p>a&#x2F;b</p>")).toBe("a/b");
  });
  it("caps descriptions at 20k", () => {
    expect(htmlToText("<p>" + "x".repeat(30000) + "</p>").length).toBe(20000);
  });
});

describe("filters", () => {
  const job = (o: Partial<Parameters<typeof makeJob>[0]>) =>
    makeJob({ source: "greenhouse", sourceId: "1", title: "Backend Engineer", company: "X", url: "https://example.com/1", ...o });
  it("matchesTerms on title tokens and phrases", () => {
    const j = job({ description: "We use Rust" });
    expect(matchesTerms(j, [])).toBe(true);
    expect(matchesTerms(j, ["senior backend engineer"])).toBe(true); // 'backend' in title
    expect(matchesTerms(j, ["rust"])).toBe(true); // phrase in description
    expect(matchesTerms(j, ["designer"])).toBe(false);
  });
  it("keepAtsJob needs remote or relocation", () => {
    expect(keepAtsJob(job({ location: "Berlin" }), [])).toBe(false);
    expect(keepAtsJob(job({ location: "Remote" }), [])).toBe(true);
    expect(keepAtsJob(job({ location: "Berlin", description: "relocation package included" }), [])).toBe(true);
    expect(keepAtsJob(job({ location: "Remote" }), ["designer"])).toBe(false);
  });
});
