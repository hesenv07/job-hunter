import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { factsTodos, loadFacts, parseFacts, stripTodos, tryLoadFacts } from "../src/config/facts.js";

const BASE = `full_name: Real Person\nemail: real@company.test\n`;
function withFile(text: string) {
  const dir = mkdtempSync(join(tmpdir(), "jh-facts-"));
  process.env.JOB_HUNTER_DATA = dir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile-facts.yaml"), text);
}

describe("facts schema", () => {
  it("parses the shipped example template", () => {
    const f = parseFacts(readFileSync(join(__dirname, "../examples/profile-facts.example.yaml"), "utf8"));
    expect(f.salary_expectations?.eu_annual_eur).toBe(90000);
    expect(f.skill_years?.typescript).toBe(6);
    expect(f.referral).toBeNull();
    expect(f.consent_policy?.certify_truthful).toBe("founder");
    expect(f.education?.[0]).toMatchObject({ degree: "Master's" });
    expect(factsTodos(f)).toEqual([]);
  });
  it("stays backward compatible (old minimal files and string languages)", () => {
    const f = parseFacts(`${BASE}languages: [English, German]\nsalary_expectation_usd_year: 90000\n`);
    expect(f.languages).toEqual(["English", "German"]);
    expect(f.first_name).toBe("Real");
  });
  it("rejects wrong types", () => {
    expect(() => parseFacts(`${BASE}skill_years: {react: lots}\n`)).toThrow();
    expect(() => parseFacts(`${BASE}consent_policy: {certify_truthful: maybe}\n`)).toThrow();
  });
});

describe("TODO gate", () => {
  it("finds TODO values at any depth, case-insensitively, with dotted keys", () => {
    const raw = { a: "TODO", b: { c: "TODO: ask", d: ["x", "todo later"] }, e: "fine", f: 3 };
    expect(factsTodos(raw)).toEqual(["a", "b.c", "b.d.1"]);
  });
  it("stripTodos removes them and keeps the rest", () => {
    expect(stripTodos({ a: "TODO", b: { c: "TODO", d: 1 }, l: ["TODO", "x"] })).toEqual({ b: { d: 1 }, l: ["x"] });
  });
  it("loadFacts throws listing the unconfirmed fields", () => {
    withFile(`${BASE}phone: TODO\nsalary_expectations:\n  eu_annual_eur: "TODO: decide"\n`);
    expect(() => loadFacts()).toThrow("profile-facts.yaml has unconfirmed TODO fields: phone, salary_expectations.eu_annual_eur");
    const r = tryLoadFacts();
    expect(r.facts).toBeNull();
    expect(r.error).toMatch(/unconfirmed TODO fields/);
  });
  it("loads once the TODOs are gone", () => {
    withFile(`${BASE}phone: "+1 555 0123"\n`);
    expect(loadFacts()?.phone).toBe("+1 555 0123");
  });
  it("parseFacts drops TODO values (treated as missing)", () => {
    expect(parseFacts(`${BASE}phone: TODO\n`).phone).toBeUndefined();
  });
});
