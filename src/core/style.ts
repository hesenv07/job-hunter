// House style for every text we send in the founder's name (letters, emails, subjects,
// form answers). Two layers: instructions for the LLM (STYLE_RULES) and a hard sanitizer
// (humanize) that runs on every outgoing string regardless of what the model did.

export const STYLE_RULES = `STYLE (mandatory):
- Never use the em dash (—) or en dash (–). Use a comma, period, colon or plain hyphen instead.
- Write like a busy engineer, not a marketer: short sentences, concrete facts, no hype.
- Never point out what the candidate lacks (missing years, domains or tools). Focus only on real matches.
- Do not use these phrases/words: "I am excited to", "I'm excited to", "thrilled", "delve", "leverage", "Furthermore", "Moreover", "In today's fast-paced", "passionate about", "I am writing to express my interest", "esteemed", "tapestry", "synergy", "cutting-edge", "game-changer", "seamless", "robust" (as filler), "spearheaded", "proven track record".`;

/** Replacements for common AI tells. Order matters (longest first). */
const TELLS: [RegExp, string][] = [
  [/\bI am writing to express my (strong )?interest in\b/gi, "I'm applying for"],
  [/\bI(?: am|'m) (?:very |really |truly )?(?:excited|thrilled|delighted|eager) to\b/gi, "I'd like to"],
  [/\bI(?: am|'m) (?:very |really |truly )?(?:excited|thrilled|delighted) (?:about|by)\b/gi, "I like"],
  [/\b(?:thrilled|delighted)\b/gi, "glad"],
  [/\bdelv(?:e|es|ed|ing) (?:into|deeper into)\b/gi, "look into"],
  [/\bdelving\b/gi, "digging"],
  [/\bdelved\b/gi, "dug"],
  [/\bdelves\b/gi, "digs"],
  [/\bdelve\b/gi, "dig"],
  [/\bleveraging\b/gi, "using"],
  [/\bleveraged\b/gi, "used"],
  [/\bleverages\b/gi, "uses"],
  [/\bleverage\b/gi, "use"],
  [/(^|[.!?]\s+)(?:Furthermore|Moreover|Additionally),\s*/g, "$1Also, "],
  [/\bIn today's (?:fast-paced|rapidly evolving|ever-changing)[^,.]*,\s*/gi, ""],
  [/\bpassionate about\b/gi, "interested in"],
  [/\bproven track record\b/gi, "record"],
  [/\bspearheaded\b/gi, "led"],
  [/\bcutting-edge\b/gi, "modern"],
  [/\bseamless(ly)?\b/gi, "smooth$1"],
  [/\bsynerg(y|ies)\b/gi, "fit"],
  [/\besteemed\b/gi, ""],
  [/\btapestry of\b/gi, "mix of"],
  [/\bgame[- ]changer\b/gi, "big step"],
  [/(^|\n|[.!?]\s+)Here(?: is|'s) (?:what|how) (?:matches|fits|aligns with) your (?:needs|requirements)[.:]\s*/gi, "$1"],
  [/(^|\n|[.!?]\s+)Here(?: is|'s) (?:why|how) I(?:'m| am) a (?:good|strong|great) fit[.:]\s*/gi, "$1"],
];

export const AI_TELL_WORDS = /\b(excited to|thrilled|delve|leverag\w*|furthermore|moreover|passionate about|esteemed|tapestry|synergy|cutting-edge|game-changer|spearheaded|proven track record)\b/i;

/** Replace em/en dashes sensibly: numeric ranges -> hyphen, spaced clause dashes -> comma, others -> hyphen. */
export function stripDashes(s: string): string {
  return s
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2") // 3–5 years, 2020–2023
    .replace(/\s+[—–]\s*$/gm, ".") // dangling dash at line end
    .replace(/^\s*[—–]\s+/gm, "- ") // dash used as a bullet
    .replace(/\s+[—–]\s+/g, ", ") // clause break "x — y"
    .replace(/([A-Za-z])—([A-Za-z])/g, "$1, $2") // unspaced em dash between words = clause break
    .replace(/[—–]/g, "-") // anything left
    .replace(/,\s*,/g, ",")
    .replace(/,\s*([.!?])/g, "$1");
}

/** Hard post-processing for every outgoing text. Idempotent. */
export function humanize(text: string): string {
  let s = stripDashes(text.replace(/―|‒/g, "-"));
  for (const [re, rep] of TELLS) s = s.replace(re, rep);
  // capitalise sentence starts that a replacement may have lower-cased / emptied
  s = s.replace(/(^|[.!?]\s+)([a-z])(?=[a-z']*\s)/g, (_m, p: string, c: string) => p + c.toUpperCase());
  return s.replace(/[ \t]{2,}/g, " ").replace(/ +([,.])/g, "$1").trim();
}

/** Founder writing rules from profile-facts.yaml, appended to writing prompts. */
export function factsRules(facts: { writing_rules?: string[] } | null | undefined): string {
  const r = (facts?.writing_rules ?? []).filter(Boolean).slice(0, 20);
  return r.length ? `\nFOUNDER RULES (must follow):\n${r.map((x) => `- ${x}`).join("\n")}` : "";
}

/** Removes every sentence that matches a forbidden claim (hard guarantee, independent of the model). */
export function stripForbiddenClaims(text: string, facts: { forbidden_claims?: string[] } | null | undefined): string {
  const res = (facts?.forbidden_claims ?? []).map((p) => { try { return new RegExp(p, "i"); } catch { return null; } }).filter(Boolean) as RegExp[];
  if (!res.length) return text;
  return text
    .split("\n")
    .map((line) => line.split(/(?<=[.!?])\s+/).filter((sent) => !res.some((re) => re.test(sent))).join(" "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** Remaining tells after humanize (for tests / regeneration decisions). */
export function styleIssues(text: string): string[] {
  const out: string[] = [];
  if (/[–—]/.test(text)) out.push("dash");
  const m = text.match(AI_TELL_WORDS);
  if (m) out.push(`tell:${m[0]}`);
  return out;
}
