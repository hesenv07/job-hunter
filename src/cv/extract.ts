import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { paths } from "../config/paths.js";

export const CV_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"];
/** Optional founder notes next to the CV (positioning, numbers, target roles). Never treated as the CV itself. */
export const CONTEXT_FILE = "context.md";

export function readCvContext(dir = paths.cvDir): { text: string; sha256: string } | null {
  const p = join(dir, CONTEXT_FILE);
  if (!existsSync(p)) return null;
  const text = readFileSync(p, "utf8").slice(0, 20000);
  return { text, sha256: createHash("sha256").update(text).digest("hex") };
}

export interface CvFile { path: string; filename: string; ext: string; sha256: string; mtimeMs: number }

/** The active CV = most recently modified supported file in data/cv/. */
export function findActiveCv(dir = paths.cvDir): CvFile | null {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => CV_EXTENSIONS.includes(extname(f).toLowerCase()) && !f.startsWith(".") && f.toLowerCase() !== CONTEXT_FILE)
    .map((f) => ({ f, st: statSync(join(dir, f)) }))
    .filter((x) => x.st.isFile())
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  if (!files.length) return null;
  const p = join(dir, files[0].f);
  return {
    path: p,
    filename: files[0].f,
    ext: extname(p).toLowerCase(),
    sha256: createHash("sha256").update(readFileSync(p)).digest("hex"),
    mtimeMs: files[0].st.mtimeMs,
  };
}

export interface ExtractedCv { text: string; pages: number | null; ext: string }

export async function extractCvText(path: string): Promise<ExtractedCv> {
  const ext = extname(path).toLowerCase();
  const buf = readFileSync(path);
  if (ext === ".pdf") {
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const joined = (Array.isArray(text) ? text : [text]).join("\n\f\n");
    return { text: tidy(joined), pages: totalPages, ext };
  }
  if (ext === ".docx") {
    const mammoth = await import("mammoth");
    const r = await mammoth.extractRawText({ buffer: buf });
    return { text: tidy(r.value), pages: null, ext };
  }
  return { text: tidy(buf.toString("utf8")), pages: null, ext };
}

function tidy(s: string): string {
  return s.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
