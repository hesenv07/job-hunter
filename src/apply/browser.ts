import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { log } from "../core/log.js";

export interface LaunchOptions { headless?: boolean; channel?: "chrome" | "chromium" }

/**
 * Launch the browser. Preferred channel first ("chrome" = installed Google Chrome), then the other
 * option (bundled chromium) as a fallback. If neither works the error explains how to fix it.
 */
export async function launchBrowser(opts: LaunchOptions = {}): Promise<Browser> {
  const headless = opts.headless ?? true;
  const order: Array<"chrome" | "chromium"> = (opts.channel ?? "chrome") === "chrome" ? ["chrome", "chromium"] : ["chromium", "chrome"];
  const errors: string[] = [];
  for (const ch of order) {
    try {
      return await chromium.launch(ch === "chrome" ? { channel: "chrome", headless } : { headless });
    } catch (e) {
      errors.push(`${ch}: ${String((e as Error).message).split("\n")[0]}`);
    }
  }
  throw new Error(`no usable browser (${errors.join("; ")}). Install Google Chrome or run: npx playwright install chromium`);
}

/** One isolated context per application: no shared cookies or storage between applications. */
export async function newApplicationContext(browser: Browser, timeoutMs = 30_000): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
    acceptDownloads: false,
    permissions: [],
  });
  ctx.setDefaultTimeout(timeoutMs);
  ctx.setDefaultNavigationTimeout(timeoutMs);
  return ctx;
}

const safeStep = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "step";

/** Writes `<jobId>-<step>-<ts>.png` (full page) into dir and returns the path. Never throws. */
export async function screenshot(page: Page, dir: string, jobId: number, step: string): Promise<string | null> {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${Math.trunc(Number(jobId)) || 0}-${safeStep(step)}-${Date.now()}.png`);
    await page.screenshot({ path: file, fullPage: true });
    return file;
  } catch (e) {
    log.warn("apply: screenshot failed", { step, err: String((e as Error).message).slice(0, 100) });
    return null;
  }
}
