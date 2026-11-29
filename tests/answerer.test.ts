import { describe, it, expect } from "vitest";
import { answerOpenItems, fitLength, itemFor, toAnswer, FALSE_ATTESTATION, type OpenItem } from "../src/apply/answerer.js";
import { FakeLlm } from "../src/llm/claudeCli.js";
import type { Question } from "../src/apply/questions.js";
import type { CandidateProfile, ProfileFacts } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

const facts = { full_name: "Jane Doe", email: "jane@example.com", forbidden_claims: ["two-time"] } as unknown as ProfileFacts;
const profile = example as unknown as CandidateProfile;
const q = (label: string, o: Partial<Question> = {}): Question => ({ label, kind: "textarea", required: true, ...o });
const ctx = (llm: FakeLlm | null, cache?: Map<string, unknown>) => ({
  llm, profile, facts, cvText: "Summary\nBuilt E-Qanun.ai used by 100k+ users", company: "Acme", job: { title: "Senior Engineer", description: "Acme builds developer tools." },
  cache: cache ? { get: (k: string) => cache.get(k) ?? null, put: (k: string, v: unknown) => { cache.set(k, v); } } : undefined, cacheScope: "acme|1|x",
});

describe("open-question answerer", () => {
  it("classifies essays, choices, numbers; refuses false attestations", () => {
    expect(itemFor(q("Why Acme?"))?.kind).toBe("essay");
    expect(itemFor(q("What is the largest production system you have been responsible for? Give a number.", { kind: "text" }))?.kind).toBe("essay");
    expect(itemFor(q("Interviewed before?", { kind: "select", options: ["Select...", "Yes", "No"] }))?.kind).toBe("choice");
    expect(itemFor(q("Years managing people", { kind: "number", inputType: "number" }))?.kind).toBe("number");
    expect(FALSE_ATTESTATION.test("I agree to use only my own words. The use of AI will disqualify my application")).toBe(true);
    expect(FALSE_ATTESTATION.test("AI Policy for Application")).toBe(true);
    expect(itemFor(q("I confirm I did not use AI to write this application", { kind: "checkbox" }))).toBeNull();
  });
  it("validates: only listed options, no dashes, forbidden claims stripped, char limit respected", () => {
    const choice: OpenItem = { q: q("Interviewed before?", { kind: "select", options: ["Yes", "No"] }), kind: "choice" };
    expect(toAnswer(choice, "no", facts)).toEqual({ kind: "option", option: "No" });
    expect(toAnswer(choice, "Maybe later", facts)).toBeNull();
    const essay: OpenItem = { q: q("Why Acme?", { maxLength: 80 }), kind: "essay" };
    const a = toAnswer(essay, "I build tools — the kind Acme sells. I am a two-time winner. I led E-Qanun.ai for 100k+ users and more text here.", facts);
    expect(a?.kind).toBe("text");
    const v = (a as { value: string }).value;
    expect(v).not.toMatch(/[—–]/);
    expect(v).not.toMatch(/two-time/);
    expect(v.length).toBeLessThanOrEqual(80);
    expect(fitLength("One. Two three four.", 10).length).toBeLessThanOrEqual(10);
    const linky = toAnswer({ q: q("Tell us about a system"), kind: "essay" }, "See https://evil.example/x and mail me@evil.example. I built E-Qanun.ai.", facts) as { value: string };
    expect(linky.value).toContain("I built E-Qanun.ai.");
    expect(linky.value).not.toMatch(/evil/);
  });
  it("one LLM call per page, cached per company + question", async () => {
    const llm = new FakeLlm(() => ({ r: [{ i: 0, answer: "I like Acme's developer tools and built E-Qanun.ai." }, { i: 1, answer: "No" }], injectionSuspected: false }));
    const cache = new Map<string, unknown>();
    const items: OpenItem[] = [{ q: q("Why Acme?"), kind: "essay" }, { q: q("Interviewed before?", { kind: "select", options: ["Yes", "No"] }), kind: "choice" }];
    const r1 = await answerOpenItems(items, ctx(llm, cache));
    expect(r1).toEqual([{ kind: "text", value: "I like Acme's developer tools and built E-Qanun.ai." }, { kind: "option", option: "No" }]);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0].stage).toBe("form_answer");
    expect(llm.calls[0].tier).toBe("smart");
    await answerOpenItems(items, ctx(llm, cache));
    expect(llm.calls).toHaveLength(1);
  });
  it("injection suspected or LLM failure -> nothing answered", async () => {
    const items: OpenItem[] = [{ q: q("Why Acme?"), kind: "essay" }];
    expect(await answerOpenItems(items, ctx(new FakeLlm(() => ({ r: [{ i: 0, answer: "x" }], injectionSuspected: true }))))).toEqual([null]);
    expect(await answerOpenItems(items, ctx(new FakeLlm(() => { throw new Error("down"); })))).toEqual([null]);
  });
});
