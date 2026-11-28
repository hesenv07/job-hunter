// Normalization used for dedupe (company + role) and matching.

const COMPANY_SUFFIX = /\b(inc|inc\.|llc|ltd|ltd\.|limited|gmbh|ag|bv|b\.v\.|sa|s\.a\.|sas|srl|plc|corp|corporation|co|company|oy|ab|as|aps|pty|pte|kk|labs?|technologies|technology|tech|hq|group|holdings?)\b\.?/g;

export function normCompany(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(b\.v|n\.v|s\.a|s\.l|s\.r\.l)\.?(?=\s|$|,)/g, " ")
    .replace(/&/g, " and ")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(COMPANY_SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SENIORITY = /\b(sr|senior|jr|junior|lead|staff|principal|mid|mid-level|intermediate|i{1,3}|iv|level \d|l\d)\b\.?/g;

/** Role family used for "same company + role" dedupe: strip seniority, location, punctuation. */
export function normRole(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s[-–|@,]\s.*$/, " ")
    .replace(/\b(remote|hybrid|onsite|on-site|contract|full[- ]?time|part[- ]?time|m\/w\/d|f\/m\/d|m\/f\/d|w\/m\/d)\b/g, " ")
    .replace(SENIORITY, " ")
    .replace(/\bengineer(ing)?\b/g, "engineer")
    .replace(/\bdeveloper\b/g, "engineer")
    .replace(/\bdev\b/g, "engineer")
    .replace(/[^a-z0-9+# ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function dedupeKey(company: string, title: string): string {
  return `${normCompany(company)}|${normRole(title)}`;
}

export function stripHtml(html: string, max = 20000): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&rsquo;|&lsquo;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, max);
}
