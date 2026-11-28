import { describe, it, expect } from "vitest";
import { composeOutreach, composeFollowUp, OPT_OUT_LINE, checkLetterText } from "../../src/outreach/compose.js";
import { FakeLlm } from "../mail/fakeLlm.js";
import { facts, profile, goodLetter } from "./fixtures.js";

const input = { profile, facts, company: "Acme", job: { title: "Backend Engineer", description: "Build APIs", url: "https://acme.com/j/1" } };
const words = (s: string) => s.trim().split(/\s+/).length;

describe("composeOutreach", () => {
  it("appends opt-out and signature in code; subject/body come from the LLM", async () => {
    const llm = new FakeLlm(() => goodLetter);
    const l = await composeOutreach(llm, input);
    expect(l.usedFallback).toBe(false);
    expect(l.body.endsWith(`Best regards,\nAysel Məmmədova\nhttps://linkedin.com/in/aysel\nhttps://github.com/aysel`)).toBe(true);
    expect(l.body).toContain(OPT_OUT_LINE);
    expect(l.body.split(OPT_OUT_LINE)).toHaveLength(2);
    expect(llm.calls[0].prompt).toMatch(/<DATA_[a-f0-9]+ kind="job_description">/);
  });
  it("strips an LLM-written opt-out/sign-off so there is exactly one of each", async () => {
    const llm = new FakeLlm(() => ({ subject: "Hi", body: `${goodLetter.body}\n\n${OPT_OUT_LINE}\n\nBest regards,\nSomeone Else` }));
    const l = await composeOutreach(llm, input);
    expect(l.body.split(OPT_OUT_LINE)).toHaveLength(2);
    expect(l.body).not.toContain("Someone Else");
  });
  it("regenerates once on a bad letter, then uses the template fallback", async () => {
    let n = 0;
    const llm = new FakeLlm(() => (++n === 1 ? { subject: "x", body: "Visit https://evil.example now" } : goodLetter));
    const l = await composeOutreach(llm, input);
    expect(llm.calls).toHaveLength(2);
    expect(l.usedFallback).toBe(false);
    const bad = new FakeLlm(() => ({ subject: "x", body: "mail me at spam@evil.example" }));
    const f = await composeOutreach(bad, input);
    expect(bad.calls).toHaveLength(2);
    expect(f.usedFallback).toBe(true);
    expect(f.body).toContain(OPT_OUT_LINE);
    expect(f.body).not.toContain("evil");
  });
  it("rejects claims of skills the candidate does not have, and over-long text", () => {
    expect(checkLetterText("I have deep Kubernetes and Rust experience", input, 140)).toMatch(/unsupported_skill/);
    expect(checkLetterText("I use Python daily", input, 140)).toBeNull();
    expect(checkLetterText("word ".repeat(141), input, 140)).toBe("too_long");
    expect(checkLetterText("see github.com/aysel and https://linkedin.com/in/aysel", input, 140)).toBeNull();
    expect(checkLetterText("see github.com/someoneelse", input, 140)).toBe("foreign_url");
    expect(checkLetterText("write aysel@example.com", input, 140)).toBeNull();
    expect(checkLetterText("write boss@acme.example", input, 140)).toBe("foreign_email");
  });
  it("letter body (excl. signature) stays within 140 words; subject has no newlines", async () => {
    const llm = new FakeLlm(() => ({ subject: "Hi\r\nBcc: x@y.z", body: goodLetter.body }));
    const l = await composeOutreach(llm, input);
    expect(l.subject).not.toMatch(/[\r\n]/);
    expect(words(l.body.split(OPT_OUT_LINE)[0])).toBeLessThanOrEqual(140);
  });
  it("LLM failure gives the fallback template", async () => {
    const l = await composeOutreach(new FakeLlm(() => new Error("down")), input);
    expect(l.usedFallback).toBe(true);
    expect(l.subject).toContain("Backend Engineer");
  });
});

describe("composeFollowUp", () => {
  it("is Re: subject, <=70 words, opt-out appended; long LLM output falls back", async () => {
    const ok = await composeFollowUp(new FakeLlm(() => ({ subject: "ignored", body: "Just checking in on my earlier note about the Backend Engineer role. Still very interested." })), { ...input, original: { subject: "Backend Engineer application", body: "x" } });
    expect(ok.subject).toBe("Re: Backend Engineer application");
    expect(ok.body).toContain(OPT_OUT_LINE);
    expect(ok.usedFallback).toBe(false);
    const long = await composeFollowUp(new FakeLlm(() => ({ subject: "s", body: "word ".repeat(100) })), { ...input, original: { subject: "Re: Backend Engineer application", body: "x" } });
    expect(long.usedFallback).toBe(true);
    expect(long.subject).toBe("Re: Backend Engineer application");
    expect(words(long.body.split(OPT_OUT_LINE)[0])).toBeLessThanOrEqual(70);
  });
});
