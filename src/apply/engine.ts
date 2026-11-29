import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { humanize, stripDashes } from "../core/style.js";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Locator, Page } from "playwright";
import type { AtsKind } from "../types.js";
import { assertNotHalted, isHalted, KilledError } from "../core/killswitch.js";
import { log } from "../core/log.js";
import { launchBrowser, newApplicationContext, screenshot } from "./browser.js";
import { isAllowedAtsUrl } from "./urls.js";
import { BLOCKER_SCRIPT, OPTIONS_SCRIPT, ROOT_SCRIPT, SCAN_SCRIPT, STATE_SCRIPT } from "./pageScripts.js";
import { describeAnswer, isPlaceholderOption, resolveQuestions, wantsCoverLetter, type Answer, type Question, type QuestionKind } from "./questions.js";
import type { ApplyInput, ApplyResult } from "./types.js";
import { FALSE_ATTESTATION, itemFor } from "./answerer.js";

export interface AdapterSpec {
  ats: AtsKind;
  /** Candidate selectors for the form root, first visible match wins. */
  formSelector: string;
  /** Selector for the final submit control. */
  submitSelector: string;
  /** Visible after a successful submission. */
  confirmationSelector?: string;
  confirmationUrl?: RegExp;
  /** Wait after uploading the CV because the ATS auto-parses it into fields (ms). */
  settleAfterUploadMs?: number;
  /** Optional hook (e.g. click through to the form). Must not submit anything. */
  prepare?: (page: Page) => Promise<void>;
}

interface RawField {
  id: string; kind: QuestionKind; inputType: string; label: string; name: string; elId: string;
  placeholder: string; required: boolean; options: string[]; accept: string; maxLength: number; multiple: boolean;
  /** File input of a "autofill from resume" parser (never used for the real upload). */
  autofill?: boolean;
  /** aria-controls of a combobox (its listbox id). */
  controls?: string;
}

/** Per-action cap: a field that cannot be filled within a few seconds will not be filled in 30. */
const ACTION_TIMEOUT_MS = 5_000;
/** Whole-application budget (open, fill, submit). Overruns end as needs_founder, never as a half-filled submit. */
export const APPLY_BUDGET_MS = 180_000;
/** Greenhouse (and similar) e-mailed one-time code shown AFTER submit: an explicit human check. */
export const VERIFY_STEP = /verification code (was|has been) sent|enter the \d+[- ]character code|code to confirm you'?re a human|security code/i;
/** Reason used when the security-code step could not be completed (no relay / no reply in time). */
export const VERIFY_NOT_DONE = "email verification not completed";
const SUBMIT_TEXT = /^\s*(submit|send)( (my |your |the )?application)?\s*$/i;

const CONFIRM_TEXT = /thank you for (applying|your application|submitting)|thanks for applying|application (has been |was )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|successfully submitted|your application is (in|complete)/i;
const NEXT_BTN = /^(next|continue|next step|save and continue)\b/i;

const fieldKey = (f: RawField) => f.id;
const loc = (page: Page, f: RawField, opt?: number): Locator =>
  page.locator(`[data-jh-id="${f.id}"]${opt === undefined ? "" : `[data-jh-opt="${opt}"]`}`);

/**
 * Locator that survives a React re-mount: ATS resume parsers (Greenhouse job-boards) re-render the inputs
 * after the CV upload, dropping our data-jh-id tag. Fall back to the element's own id / name.
 */
async function liveLoc(page: Page, f: RawField): Promise<Locator> {
  const tagged = loc(page, f);
  if ((await tagged.count()) > 0 || (!f.elId && !f.name)) return tagged;
  const q = (v: string) => v.replace(/["\\]/g, "\\$&");
  return page.locator(f.elId ? `[id="${q(f.elId)}"]` : `[name="${q(f.name)}"]`).first();
}

function acceptsFile(accept: string, file: string): boolean {
  const tokens = accept.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const ext = extname(file).toLowerCase();
  const mime: Record<string, string> = { ".pdf": "application/pdf", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".txt": "text/plain", ".rtf": "application/rtf" };
  return tokens.some((t) => t === ext || t === mime[ext] || (t.endsWith("/*") && (mime[ext] ?? "").startsWith(t.slice(0, -1))));
}

async function dismissCookieBanner(page: Page): Promise<void> {
  try {
    const btn = page.locator('[id*="cookie" i] button, [class*="cookie" i] button, [id*="consent" i] button, [class*="consent" i] button')
      .filter({ hasText: /^(reject all|decline|only necessary|necessary only|reject|deny|accept all|accept|got it|ok|allow all)$/i });
    const n = await btn.count();
    if (!n) return;
    // prefer the least permissive choice
    const reject = btn.filter({ hasText: /reject|decline|necessary|deny/i });
    await ((await reject.count()) ? reject : btn).first().click({ timeout: 2000 });
  } catch { /* best effort */ }
}

async function blockers(page: Page): Promise<{ captcha: string | null; login: boolean }> {
  try { return (await page.evaluate(BLOCKER_SCRIPT + "()")) as { captcha: string | null; login: boolean }; }
  catch { return { captcha: null, login: false }; }
}

async function pageState(page: Page, root: string): Promise<{ text: string; hasForm: boolean; invalid: string[] }> {
  try { return (await page.evaluate(`${STATE_SCRIPT}(${JSON.stringify(root)})`)) as { text: string; hasForm: boolean; invalid: string[] }; }
  catch { return { text: "", hasForm: true, invalid: [] }; }
}

/**
 * The visible candidate root holding the most form controls, or "body". `scan` targets exactly that
 * (tagged) element; `state` is the plain selector it matched, still meaningful after a navigation.
 */
async function pickRoot(page: Page, selector: string): Promise<{ scan: string; state: string }> {
  const sels = selector.split(",").map((x) => x.trim()).filter(Boolean);
  try {
    const r = (await page.evaluate(`${ROOT_SCRIPT}(${JSON.stringify(sels)})`)) as { n: number; sel: number };
    return r.n > 0 ? { scan: '[data-jh-root="1"]', state: sels[r.sel] } : { scan: "body", state: "body" };
  } catch { return { scan: "body", state: "body" }; }
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const optionLocator = (page: Page, f: RawField): Locator =>
  f.controls ? page.locator(`[id="${f.controls.replace(/"/g, "")}"] [role="option"]`) : page.locator('[role="listbox"] [role="option"]:visible, [class*="select__option"]:visible, [role="option"]:visible');

async function readComboOptions(page: Page, f: RawField): Promise<string[]> {
  const l = await liveLoc(page, f);
  try {
    await l.click({ timeout: 3000 });
    await page.waitForTimeout(250);
    const controls = f.controls || (await l.getAttribute("aria-controls").catch(() => null)) || "";
    if (controls) f.controls = controls;
    const opts = (await page.evaluate(`${OPTIONS_SCRIPT}(${JSON.stringify(controls || null)})`)) as string[];
    await page.keyboard.press("Escape");
    return opts;
  } catch { return []; }
}

async function applyAnswer(page: Page, f: RawField, a: Answer): Promise<boolean> {
  try {
    if (a.kind === "text") {
      await (await liveLoc(page, f)).fill(a.value.length > 60 ? humanize(a.value) : stripDashes(a.value));
      return true;
    }
    if (a.kind === "check") {
      await (await liveLoc(page, f)).setChecked(a.checked, { force: true });
      return true;
    }
    const wanted = a.kind === "option" ? [a.option] : a.options;
    for (const w of wanted) {
      if (f.kind === "select") {
        await (await liveLoc(page, f)).selectOption({ label: w });
      } else if (f.kind === "radio" || f.kind === "checkboxgroup") {
        const idx = f.options.indexOf(w);
        if (idx < 0) return false;
        await loc(page, f, idx).setChecked(true, { force: true });
      } else if (f.kind === "buttons") {
        const idx = f.options.indexOf(w);
        if (idx < 0) return false;
        await loc(page, f, idx).click();
      } else if (f.kind === "combobox") {
        const l = await liveLoc(page, f);
        await l.click();
        const exact = new RegExp(`^\\s*${escRe(w)}\\s*$`, "i");
        let opt = optionLocator(page, f).filter({ hasText: exact }).first();
        if (!(await opt.isVisible().catch(() => false))) {
          // long (virtualised) lists: type to filter, then pick the exact option
          await l.pressSequentially(w.slice(0, 40), { delay: 15 }).catch(() => undefined);
          await page.waitForTimeout(300);
          opt = optionLocator(page, f).filter({ hasText: exact }).first();
          if (!f.options.length && !(await opt.isVisible().catch(() => false))) {
            // async search box: retype only the first part ("Baku" of "Baku, Azerbaijan") and take the best hit
            const head = w.split(",")[0].trim();
            if (head !== w) {
              await l.fill("").catch(() => undefined);
              await l.pressSequentially(head.slice(0, 40), { delay: 15 }).catch(() => undefined);
              await page.waitForTimeout(800);
            }
            opt = optionLocator(page, f).filter({ hasText: new RegExp(escRe(head), "i") }).first();
          }
        }
        await opt.click({ timeout: 3000 });
      }
    }
    return true;
  } catch (e) {
    log.warn("apply: could not set field", { kind: f.kind, err: String((e as Error).message).split("\n")[0].slice(0, 120) });
    return false;
  }
}

type FileRole = "resume" | "cover" | "other";
function fileRole(f: RawField): FileRole {
  const t = `${f.label} ${f.name} ${f.elId}`.toLowerCase();
  if (/cover|letter|motivation/.test(t)) return "cover";
  if (/resume|\bcv\b|curriculum|_cv|cv_/.test(t)) return "resume";
  return "other";
}

export async function runApplication(spec: AdapterSpec, input: ApplyInput, formUrl: string): Promise<ApplyResult> {
  const result: ApplyResult = { status: "failed", screenshots: [], answers: {}, unanswered: [], formUrl };
  const timeout = input.timeoutMs ?? 30_000;
  const budgetMs = input.budgetMs ?? APPLY_BUDGET_MS;
  const startedAt = Date.now();
  const overBudget = () => Date.now() - startedAt > budgetMs;
  const jobId = input.job.id;
  let watchdog: NodeJS.Timeout | null = null;
  let watchdogFired = false;
  let coverLetter = input.coverLetter;
  const tmp = mkdtempSync(join(tmpdir(), "jh-apply-"));
  let browser: import("playwright").Browser | undefined;
  let clicked = false;
  const shot = async (page: Page, step: string) => {
    const p = await screenshot(page, input.screenshotDir, jobId, step);
    if (p) result.screenshots.push(p);
  };
  const finish = (status: ApplyResult["status"], reason?: string): ApplyResult => {
    result.status = status;
    result.coverLetterUsed = coverLetter;
    if (reason) result.reason = reason;
    log.info("apply: result", { job: jobId, ats: spec.ats, status, reason });
    return result;
  };

  try {
    if (!existsSync(input.cvPath)) return finish("failed", "cv file not found");
    if (!input.dryRun && isHalted().halted) return finish("failed", "kill switch / paused: not submitting");

    browser = await launchBrowser({ headless: input.headless ?? true, channel: input.browserChannel });
    const ctx = await newApplicationContext(browser, timeout);
    ctx.setDefaultTimeout(Math.min(timeout, input.actionTimeoutMs ?? ACTION_TIMEOUT_MS));
    // Hard stop: a stuck page can never hold the run for hours. Never fires after the submit click.
    watchdog = setTimeout(() => { if (!clicked) { watchdogFired = true; void browser?.close().catch(() => undefined as void); } }, budgetMs + 30_000);
    let blockedHost: string | null = null;
    // Abort any top-level navigation that leaves the ATS host (redirects included).
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !isAllowedAtsUrl(spec.ats, req.url())) {
        try { blockedHost = new URL(req.url()).hostname; } catch { blockedHost = "unknown"; }
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    const page = await ctx.newPage();
    // Redirect hops are not routable in Chromium, but they do emit request events: record them too.
    page.on("request", (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !isAllowedAtsUrl(spec.ats, req.url())) {
        try { blockedHost ??= new URL(req.url()).hostname; } catch { blockedHost ??= "unknown"; }
      }
    });
    const offHost = (): ApplyResult => finish("needs_founder", `redirected off ATS host${blockedHost ? ` (${blockedHost})` : ""}`);

    try {
      await page.goto(formUrl, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("load", { timeout: Math.min(timeout, 15_000) }).catch(() => undefined);
    } catch (e) {
      if (blockedHost) { return offHost(); }
      return finish("failed", `could not open form: ${String((e as Error).message).split("\n")[0].slice(0, 120)}`);
    }
    if (blockedHost || !isAllowedAtsUrl(spec.ats, page.url())) return offHost();
    await dismissCookieBanner(page);
    if (spec.prepare) { try { await spec.prepare(page); } catch (e) { log.warn("apply: prepare failed", { err: String(e).slice(0, 100) }); } }

    let b = await blockers(page);
    if (b.captcha) { await shot(page, "captcha"); return finish("needs_founder", `${b.captcha} present: cannot be completed automatically`); }
    if (b.login) { await shot(page, "login"); return finish("needs_founder", "login wall (password field): sign-in required"); }

    // wait for the form
    let root = "body";
    let stateRoot = "body";
    for (let i = 0; i < 20; i++) {
      const r = await pickRoot(page, spec.formSelector);
      root = r.scan; stateRoot = r.state;
      if (root !== "body") break;
      await page.waitForTimeout(500);
    }
    const initial = (await page.evaluate(`${SCAN_SCRIPT}(${JSON.stringify(root)})`)) as RawField[];
    // Public addresses printed on the ATS page (e.g. "questions? recruiting@acme.com"): kept as contacts.
    try {
      const txt = (await page.evaluate("(document.body && document.body.innerText) || ''")) as string;
      result.pageEmails = [...new Set((txt.match(/[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? []).map((e) => e.toLowerCase()))].slice(0, 20);
    } catch { /* best effort */ }
    const budgetStop = async (): Promise<ApplyResult> => {
      await shot(page, "time-budget");
      return finish("needs_founder", `time budget (${Math.round(budgetMs / 1000)}s) exceeded while filling the form`);
    };
    const ensureLetter = async () => {
      if (!coverLetter.trim() && input.coverLetterProvider) {
        try { coverLetter = await input.coverLetterProvider(); } catch (e) { log.warn("apply: cover letter failed", { err: String((e as Error).message).slice(0, 120) }); }
      }
      return coverLetter;
    };
    if (root === "body" && !initial.length) { await shot(page, "no-form"); return finish("needs_founder", "application form not found on page"); }

    const done = new Set<string>();
    const ctxQ = { facts: input.facts, coverLetter, llm: input.llm, company: input.job.company, job: input.job, mapCache: input.mapCache };
    let uploadedResume = false;
    const unanswered = new Set<string>();

    for (let pass = 0; pass < 4; pass++) {
      const fields = pass === 0 ? initial : ((await page.evaluate(`${SCAN_SCRIPT}(${JSON.stringify(root)})`)) as RawField[]);
      const fresh = fields.filter((f) => !done.has(fieldKey(f)));
      if (!fresh.length) break;

      // 1. files first (ATS may auto-parse and prefill)
      for (const f of fresh.filter((x) => x.kind === "file")) {
        done.add(fieldKey(f));
        if (f.autofill) continue; // resume parsers overwrite typed fields; the real resume field is separate
        if (overBudget()) return await budgetStop();
        const role = fileRole(f);
        const label = f.label || f.name || "file upload";
        if (role === "resume" || (role === "other" && !uploadedResume && f.required && /attach|upload|file|document/i.test(f.label + f.name))) {
          if (!acceptsFile(f.accept, input.cvPath)) {
            await shot(page, "file-rejected");
            return finish("needs_founder", `resume file type ${extname(input.cvPath)} not accepted by form (accept: ${f.accept})`);
          }
          await loc(page, f).setInputFiles(input.cvPath);
          uploadedResume = true;
          result.answers[label] = "resume uploaded";
        } else if (role === "cover") {
          const txt = join(tmp, "cover-letter.txt");
          const txtOk = /(^|,)\s*(\.txt|text\/plain|text\/\*)\s*(,|$)/i.test(f.accept || ",");
          if (txtOk && (f.required ? (await ensureLetter()).trim() : coverLetter.trim())) {
            writeFileSync(txt, coverLetter);
            await loc(page, f).setInputFiles(txt);
            result.answers[label] = "cover letter uploaded (txt)";
          } else if (f.required) {
            unanswered.add(`${label} (file upload; only .txt could be provided)`);
          }
        } else if (f.required) {
          unanswered.add(`${label} (file upload)`);
        }
      }
      if (uploadedResume && spec.settleAfterUploadMs && pass === 0) await page.waitForTimeout(spec.settleAfterUploadMs);

      // 2. everything else: read dropdown options, resolve all questions at once (one LLM call max), fill.
      const rest = fresh.filter((x) => x.kind !== "file");
      const qs: Question[] = [];
      for (const f of rest) {
        done.add(fieldKey(f));
        if (overBudget()) return await budgetStop();
        let options = f.options;
        if (f.kind === "combobox") { options = await readComboOptions(page, f); f.options = options; }
        qs.push({
          label: f.label, kind: f.kind, required: f.required,
          options: options.filter((o) => !isPlaceholderOption(o)),
          inputType: f.inputType, maxLength: f.maxLength || undefined,
          hints: [f.placeholder, f.name, f.elId].filter(Boolean),
        });
      }
      ctxQ.coverLetter = coverLetter;
      const resolved = await resolveQuestions(qs, ctxQ);
      // A required attestation that an AI-assisted application would make falsely ("own words", "no AI"): stop.
      const attest = qs.findIndex((q, k) => q.required && !resolved[k].answer && FALSE_ATTESTATION.test(q.label));
      if (attest >= 0) {
        await shot(page, "attestation");
        return finish("needs_founder", `false attestation required (not signed): ${qs[attest].label.slice(0, 160)}`);
      }
      // Founder: answer everything automatically. Required questions that rules/fact mapping left open (and
      // question-style "Why us?" fields) go to ONE grounded LLM call; legal/policy-flagged ones never do.
      const questionish = (q: Question) => /\?\s*$|^(why|what|how|tell|describe|share)\b/i.test(q.label.trim()) && !/cover letter|additional information|anything else/i.test(q.label);
      const policy = (k: number) => (resolved[k].factKey ?? "").startsWith("policy:");
      const openIdx = input.openAnswerer
        ? qs.map((q, k) => (q.required && !policy(k) && (!resolved[k].answer || (resolved[k].factKey === "cover_letter" && questionish(q))) && itemFor(q) ? k : -1)).filter((k) => k >= 0)
        : [];
      const coverIdx = qs.map((q, k) => (wantsCoverLetter(q) && !openIdx.includes(k) ? k : -1)).filter((k) => k >= 0);
      const blocking = qs.some((q, k) => q.required && !resolved[k].answer && !openIdx.includes(k) && !coverIdx.includes(k) && q.kind !== "file");
      if (!blocking && openIdx.length && input.openAnswerer) {
        const answers = await input.openAnswerer(openIdx.map((k) => itemFor(qs[k])!));
        openIdx.forEach((k, j) => { const a = answers[j]; resolved[k] = a ? { answer: a, source: "llm", factKey: "answerer" } : { answer: null, source: "none" }; });
      }
      // The cover letter is only written when a REQUIRED field needs it AND every other required field is
      // answerable (otherwise the application stops anyway and the letter tokens are wasted).
      const stillBlocked = qs.some((q, k) => q.required && !resolved[k].answer && !coverIdx.includes(k) && q.kind !== "file");
      if (!coverLetter.trim() && !stillBlocked && coverIdx.some((k) => qs[k].required)) {
        await ensureLetter();
        for (const k of coverIdx) {
          const q = qs[k];
          if (!resolved[k].answer && coverLetter.trim() && !(q.maxLength && coverLetter.length > q.maxLength)) resolved[k] = { answer: { kind: "text", value: coverLetter }, source: "rule", factKey: "cover_letter" };
        }
      }
      for (let k = 0; k < rest.length; k++) {
        const f = rest[k];
        if (overBudget()) return await budgetStop();
        const labelForReport = f.label || f.name || f.elId || f.kind;
        const a = resolved[k].answer;
        const unusable = !a || (a.kind === "check" && !a.checked && f.required);
        if (unusable) {
          if (f.required) unanswered.add(labelForReport);
          continue;
        }
        const ok = await applyAnswer(page, f, a);
        if (ok) result.answers[labelForReport] = describeAnswer(a);
        else if (f.required) unanswered.add(labelForReport);
      }
      await page.waitForTimeout(150);
    }

    result.unanswered = [...unanswered];

    b = await blockers(page);
    if (b.captcha) { await shot(page, "captcha"); return finish("needs_founder", `${b.captcha} present: cannot be completed automatically`); }

    if (unanswered.size) {
      await shot(page, "needs-founder");
      return finish("needs_founder", `required question(s) not answerable from profile facts: ${[...unanswered].join("; ").slice(0, 300)}`);
    }

    // submit control: the adapter's selector first, then any visible "Submit (application)" button
    // (some ATS builds render a <button> without type=submit and without a <form>).
    let submitBtn: Locator | null = null;
    for (const sel of [spec.submitSelector, 'button, input[type="submit"], [role="button"]']) {
      const cands = page.locator(sel);
      const n = await cands.count();
      for (let i = 0; i < n && !submitBtn; i++) {
        const c = cands.nth(i);
        if (!(await c.isVisible().catch(() => false))) continue;
        if (sel !== spec.submitSelector) {
          const t = ((await c.innerText().catch(() => "")) || (await c.getAttribute("value").catch(() => "")) || "").trim();
          if (!SUBMIT_TEXT.test(t)) continue;
        }
        submitBtn = c;
      }
      if (submitBtn) break;
    }
    if (overBudget()) return await budgetStop();
    if (!submitBtn) {
      const next = page.getByRole("button", { name: NEXT_BTN });
      await shot(page, "no-submit");
      return finish("needs_founder", (await next.count()) ? "multi-step form (Next/Continue button): cannot be completed automatically" : "submit button not found");
    }

    await shot(page, "filled");
    if (input.dryRun) return finish("dry_run");

    try { assertNotHalted(); } catch (e) {
      if (e instanceof KilledError) return finish("failed", "kill switch / paused: not submitting");
      throw e;
    }

    if (blockedHost || !isAllowedAtsUrl(spec.ats, page.url())) return offHost();
    const urlBefore = page.url();
    clicked = true;
    // Record what the ATS answered to the submit request (diagnostics for "clicked, nothing happened").
    page.on("response", (resp) => {
      try {
        const req = resp.request();
        if (req.method() !== "POST" || !/submit|application|apply/i.test(req.url()) || !isAllowedAtsUrl(spec.ats, req.url())) return;
        void resp.text().then((t) => { result.submitResponse = `${resp.status()} ${t.replace(/\s+/g, " ").slice(0, 300)}`; }).catch(() => undefined);
      } catch { /* ignore */ }
    });
    await submitBtn.click();
    let verified = false;

    // wait for a confirmation signal; never retry the click
    let deadline = Date.now() + timeout;
    let lastInvalid: string[] = [];
    while (Date.now() < deadline) {
      await page.waitForTimeout(400);
      const st = await pageState(page, stateRoot);
      const urlChanged = page.url() !== urlBefore;
      const m = st.text.match(CONFIRM_TEXT);
      const sel = spec.confirmationSelector ? await page.locator(spec.confirmationSelector).first().isVisible().catch(() => false) : false;
      const urlOk = spec.confirmationUrl ? spec.confirmationUrl.test(page.url()) : false;
      if (m || sel || (urlChanged && (urlOk || !st.hasForm))) {
        result.confirmationText = m ? st.text.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + 200) : st.text.slice(0, 200);
        await shot(page, "confirmation");
        return finish("submitted");
      }
      if (blockedHost) { await shot(page, "off-host"); return finish("unconfirmed", `navigation left the ATS host (${blockedHost}) after submit; unconfirmed, do not retry`); }
      // E-mailed security code ("enter the 8-character code to confirm you're a human"): an explicit human
      // check. The code is NEVER read from the mailbox. Optional founder relay (setting verificationRelay),
      // and when no code arrives the application stops here (it was not submitted) and the caller e-mails the company.
      if (!verified && VERIFY_STEP.test(st.text)) {
        await shot(page, "verification-code");
        if (!input.verificationRelay) return finish("needs_founder", VERIFY_NOT_DONE);
        const code = (await input.verificationRelay({ company: input.job.company, title: input.job.title }).catch(() => null))?.replace(/[\s-]/g, "") ?? "";
        if (!/^[A-Za-z0-9]{4,12}$/.test(code)) return finish("needs_founder", VERIFY_NOT_DONE);
        const boxes = page.locator('input[maxlength="1"]:visible');
        const nBoxes = await boxes.count();
        if (nBoxes >= code.length) {
          for (let i = 0; i < code.length; i++) await boxes.nth(i).fill(code[i]);
        } else {
          const one = page.locator('input[autocomplete="one-time-code"]:visible, input[aria-label*="code" i]:visible, input[id*="code" i]:visible, input[name*="code" i]:visible').first();
          await one.fill(code);
        }
        verified = true;
        await page.waitForTimeout(500);
        const again = page.locator(spec.submitSelector).filter({ visible: true }).first();
        for (let i = 0; i < 20 && !(await again.isEnabled().catch(() => false)); i++) await page.waitForTimeout(250);
        await again.click();
        deadline = Date.now() + timeout;
        continue;
      }
      const after = await blockers(page);
      if (after.captcha) { await shot(page, "captcha-after-submit"); return finish("needs_founder", `${after.captcha} appeared after submit: submission not confirmed`); }
      lastInvalid = st.invalid;
    }
    await shot(page, "no-confirmation");
    return finish("unconfirmed", `submit clicked but no confirmation detected (may or may not have been sent; do not retry)${lastInvalid.length ? `; page shows: ${lastInvalid.join(" | ").slice(0, 250)}` : ""}${result.submitResponse ? `; ATS answered: ${result.submitResponse.slice(0, 200)}` : ""}`);
  } catch (e) {
    if (watchdogFired && !clicked) return finish("needs_founder", `time budget (${Math.round(budgetMs / 1000)}s) exceeded: page stopped responding`);
    if (clicked) return finish("unconfirmed", `error after submit click: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 160)}`);
    return finish("failed", `unexpected error: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`);
  } finally {
    if (watchdog) clearTimeout(watchdog);
    try { await browser?.close(); } catch { /* ignore */ }
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
