// Compact, deterministic CV digest for writing prompts (~1,500 chars instead of the whole CV).
// Keeps the summary and the strongest evidence lines (numbers, leadership, shipped products).

const BULLET = /^\s*([•●▪◦‣*-]|\d+[.)])\s+/;

export function cvHighlights(cvText: string, max = 1800): string {
  const lines = cvText.split("\n").map((l) => l.trim()).filter(Boolean);
  const summaryStart = lines.findIndex((l) => /^(professional )?summary|^profile$|^about/i.test(l));
  const summary = summaryStart >= 0 ? lines.slice(summaryStart + 1, summaryStart + 5).join(" ") : lines.slice(1, 4).join(" ");
  const roles = lines.filter((l) => /\b(19|20)\d{2}\b.*\b((19|20)\d{2}|present)\b/i.test(l) && l.length < 140);
  const scored = lines
    .filter((l) => BULLET.test(l) || l.length > 60)
    .map((l) => l.replace(BULLET, "").trim())
    .map((l) => ({ l, s: (/\d/.test(l) ? 3 : 0) + (/\b(led|lead|built|launched|shipped|designed|architect|own|reduced|increased|improved|won|1st|first place|prize)\b/i.test(l) ? 2 : 0) + (/\b(ai|llm|rag|agent|react|typescript|node)\b/i.test(l) ? 1 : 0) }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s);
  const out: string[] = [`Summary: ${summary}`];
  if (roles.length) out.push(`Roles: ${roles.slice(0, 6).join(" | ")}`);
  for (const x of scored) {
    if (out.join("\n").length + x.l.length > max) break;
    if (!out.includes(`- ${x.l}`)) out.push(`- ${x.l}`);
  }
  return out.join("\n").slice(0, max);
}
