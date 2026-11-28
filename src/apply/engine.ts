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
import { BLOCKER_SCRIPT, SCAN_SCRIPT, STATE_SCRIPT } from "./pageScripts.js";
import { describeAnswer, isPlaceholderOption, resolveQuestion, type Answer, type Question, type QuestionKind } from "./questions.js";
import type { ApplyInput, ApplyResult } from "./types.js";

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
}

const CONFIRM_TEXT = /thank you for (applying|your application|submitting)|thanks for applying|application (has been |was )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|successfully submitted|your application is (in|complete)/i;
const NEXT_BTN = /^(next|continue|next step|save and continue)\b/i;

const fieldKey = (f: RawField) => f.id;
const loc = (page: Page, f: RawField, opt?: number): Locator =>
  page.locator(`[data-jh-id="${f.id}"]${opt === undefined ? "" : `[data-jh-opt="${opt}"]`}`);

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

async function pickRoot(page: Page, selector: string): Promise<string> {
  for (const s of selector.split(",").map((x) => x.trim())) {
    try { if (await page.locator(s).first().isVisible()) return s; } catch { /* next */ }
  }
  return "body";
}

async function readComboOptions(page: Page, l: Locator): Promise<string[]> {
  try {
    await l.click({ timeout: 3000 });
    await page.waitForTimeout(200);
    const opts = (await page.locator('[role="listbox"] [role="option"], [class*="select__option"], [role="option"]').allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
    await page.keyboard.press("Escape");
    return [...new Set(opts)];
  } catch { return []; }
}

async function applyAnswer(page: Page, f: RawField, a: Answer): Promise<boolean> {
  try {
    if (a.kind === "text") {
      await loc(page, f).fill(a.value.length > 60 ? humanize(a.value) : stripDashes(a.value));
      return true;
    }
    if (a.kind === "check") {
      await loc(page, f).setChecked(a.checked, { force: true });
      return true;
    }
    const wanted = a.kind === "option" ? [a.option] : a.options;
    for (const w of wanted) {
      if (f.kind === "select") {
        await loc(page, f).selectOption({ label: w });
      } else if (f.kind === "radio" || f.kind === "checkboxgroup") {
        const idx = f.options.indexOf(w);
        if (idx < 0) return false;
        await loc(page, f, idx).setChecked(true, { force: true });
      } else if (f.kind === "buttons") {
        const idx = f.options.indexOf(w);
        if (idx < 0) return false;
        await loc(page, f, idx).click();
      } else if (f.kind === "combobox") {
        const l = loc(page, f);
        await l.click();
        await page.locator('[role="option"], [class*="select__option"]').filter({ hasText: w }).first().click({ timeout: 3000 });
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
  const jobId = input.job.id;
  const tmp = mkdtempSync(join(tmpdir(), "jh-apply-"));
  let browser;
  let clicked = false;
  const shot = async (page: Page, step: string) => {
    const p = await screenshot(page, input.screenshotDir, jobId, step);
    if (p) result.screenshots.push(p);
  };
  const finish = (status: ApplyResult["status"], reason?: string): ApplyResult => {
    result.status = status;
    if (reason) result.reason = reason;
    log.info("apply: result", { job: jobId, ats: spec.ats, status, reason });
    return result;
  };

  try {
    if (!existsSync(input.cvPath)) return finish("failed", "cv file not found");
    if (!input.dryRun && isHalted().halted) return finish("failed", "kill switch / paused: not submitting");

    browser = await launchBrowser({ headless: input.headless ?? true, channel: input.browserChannel });
    const ctx = await newApplicationContext(browser, timeout);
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
    for (let i = 0; i < 20; i++) {
      root = await pickRoot(page, spec.formSelector);
      if (root !== "body") break;
      await page.waitForTimeout(500);
    }
    const initial = (await page.evaluate(`${SCAN_SCRIPT}(${JSON.stringify(root)})`)) as RawField[];
    if (root === "body" && !initial.length) { await shot(page, "no-form"); return finish("needs_founder", "application form not found on page"); }

    const done = new Set<string>();
    const ctxQ = { facts: input.facts, coverLetter: input.coverLetter, llm: input.llm, company: input.job.company, job: input.job };
    let uploadedResume = false;
    const unanswered = new Set<string>();

    for (let pass = 0; pass < 4; pass++) {
      const fields = pass === 0 ? initial : ((await page.evaluate(`${SCAN_SCRIPT}(${JSON.stringify(root)})`)) as RawField[]);
      const fresh = fields.filter((f) => !done.has(fieldKey(f)));
      if (!fresh.length) break;

      // 1. files first (ATS may auto-parse and prefill)
      for (const f of fresh.filter((x) => x.kind === "file")) {
        done.add(fieldKey(f));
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
          if (input.coverLetter.trim() && /(^|,)\s*(\.txt|text\/plain|text\/\*)\s*(,|$)/i.test(f.accept || ",") ) {
            writeFileSync(txt, input.coverLetter);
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

      // 2. everything else
      for (const f of fresh.filter((x) => x.kind !== "file")) {
        done.add(fieldKey(f));
        let options = f.options;
        if (f.kind === "combobox") options = await readComboOptions(page, loc(page, f));
        const q: Question = {
          label: f.label, kind: f.kind, required: f.required,
          options: options.filter((o) => !isPlaceholderOption(o)),
          inputType: f.inputType, maxLength: f.maxLength || undefined,
          hints: [f.placeholder, f.name, f.elId].filter(Boolean),
        };
        const labelForReport = f.label || f.name || f.elId || f.kind;
        const res = await resolveQuestion(q, ctxQ);
        const a = res.answer;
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

    // submit control
    let submitBtn: Locator | null = null;
    const cands = page.locator(spec.submitSelector);
    for (let i = 0; i < (await cands.count()); i++) {
      const c = cands.nth(i);
      if (await c.isVisible().catch(() => false)) { submitBtn = c; break; }
    }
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
    await submitBtn.click();

    // wait for a confirmation signal; never retry the click
    const deadline = Date.now() + timeout;
    let lastInvalid: string[] = [];
    while (Date.now() < deadline) {
      await page.waitForTimeout(400);
      const st = await pageState(page, root);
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
      const after = await blockers(page);
      if (after.captcha) { await shot(page, "captcha-after-submit"); return finish("needs_founder", `${after.captcha} appeared after submit: submission not confirmed`); }
      lastInvalid = st.invalid;
    }
    await shot(page, "no-confirmation");
    return finish("unconfirmed", `submit clicked but no confirmation detected (may or may not have been sent; do not retry)${lastInvalid.length ? `; page shows: ${lastInvalid.join(" | ").slice(0, 250)}` : ""}`);
  } catch (e) {
    if (clicked) return finish("unconfirmed", `error after submit click: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 160)}`);
    return finish("failed", `unexpected error: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`);
  } finally {
    try { await browser?.close(); } catch { /* ignore */ }
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
