import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { DB } from "../db/index.js";
import { getDb, now } from "../db/index.js";
import { normCompany } from "../core/normalize.js";

/** Role mailboxes that companies publish on purpose for applicants. Deliberately NOT generic ones (hello, team, info). */
export const ROLE_LOCAL_PARTS = new Set([
  "jobs", "careers", "career", "hiring", "recruiting", "recruitment", "talent", "hr", "people", "work", "join", "joinus", "apply",
]);

export interface HttpResponse { status: number; text: string; url: string }
export type HttpGet = (url: string, opts: { timeoutMs: number; userAgent: string }) => Promise<HttpResponse>;

export const USER_AGENT = "JobHunterBot/1.0 (personal job search; polite, robots.txt respected)";
const PAGES = ["/careers", "/jobs", "/", "/contact", "/about", "/company"];
const MAX_REQUESTS = 6; // robots.txt + 5 pages
const RECHECK_DAYS = 30;
const MAX_BODY = 1_500_000;

const MAX_HOPS = 3;

export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase();
  const kind = isIP(v);
  if (kind === 4) {
    const [a, b] = v.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0);
  }
  if (kind === 6) {
    if (v === "::" || v === "::1") return true;
    const mapped = v.match(/^::ffff:(.+)$/);
    if (mapped) {
      const m = mapped[1];
      if (isIP(m) === 4) return isPrivateIp(m);
      const h = m.split(":").map((x) => parseInt(x, 16));
      if (h.length === 2 && h.every((n) => Number.isFinite(n))) return isPrivateIp(`${h[0] >> 8}.${h[0] & 255}.${h[1] >> 8}.${h[1] & 255}`);
      return true;
    }
    const first = parseInt(v.split(":")[0] || "0", 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return true; // not an IP: refuse
}

export type LookupFn = (host: string) => Promise<{ address: string }[]>;
const defaultLookup: LookupFn = (host) => dnsLookup(host, { all: true });

async function assertPublicHost(host: string, lookup: LookupFn): Promise<void> {
  if (isIP(host)) throw new Error("ip host refused");
  const addrs = await lookup(host);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("private address refused");
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    n += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

/** Safe fetcher: manual same-site redirects (max 3), DNS check of every hop, byte-capped streaming body. */
export function createHttp(deps: { fetch?: typeof fetch; lookup?: LookupFn } = {}): HttpGet {
  const f = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? defaultLookup;
  return async (url, { timeoutMs, userAgent }) => {
    await new Promise((r) => setTimeout(r, deps.fetch ? 0 : 400)); // be polite
    const origin = siteHost(url);
    if (!origin) throw new Error("unsafe url");
    let cur = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const u = new URL(cur);
      const host = siteHost(cur);
      if (!host || registrable(host) !== registrable(origin) || (u.port && u.port !== "80" && u.port !== "443")) throw new Error("off-site hop refused");
      await assertPublicHost(u.hostname, lookup);
      const res = await f(cur, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": userAgent, Accept: "text/html,text/plain;q=0.9" } });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { status: res.status, text: "", url: cur };
        cur = new URL(loc, cur).toString();
        continue;
      }
      const ct = res.headers.get("content-type") ?? "";
      const text = /text\/|html|xml/i.test(ct) || ct === "" ? await readCapped(res, MAX_BODY) : "";
      return { status: res.status, text, url: cur };
    }
    throw new Error("too many redirects");
  };
}
export const defaultHttp: HttpGet = createHttp();

// --- domain helpers ---------------------------------------------------------
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);
/** Shared hosting / platforms where a "same domain" email proves nothing about the company. */
const SHARED_HOSTS = new Set([
  "notion.site", "github.io", "vercel.app", "netlify.app", "herokuapp.com", "wixsite.com", "webflow.io", "framer.website", "carrd.co",
  "greenhouse.io", "lever.co", "ashbyhq.com", "workable.com", "smartrecruiters.com", "linkedin.com", "google.com", "gmail.com", "medium.com",
  "wordpress.com", "blogspot.com", "squarespace.com", "myshopify.com", "pages.dev", "web.app", "firebaseapp.com",
]);
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com", "live.com", "aol.com", "mail.ru", "yandex.ru", "gmx.com"]);

export function registrable(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, "").split(".");
  if (l.length <= 2) return l.join(".");
  const tld = l[l.length - 1];
  if (tld.length === 2 && SECOND_LEVEL.has(l[l.length - 2])) return l.slice(-3).join(".");
  return l.slice(-2).join(".");
}

export function siteHost(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    if (!/^https?:$/.test(u.protocol)) return null;
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!h.includes(".") || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h === "localhost" || /\.(local|internal|localhost|lan)$/.test(h)) return null;
    return h;
  } catch {
    return null;
  }
}

function emailDomainOk(emailDomain: string, site: string): boolean {
  if (SHARED_HOSTS.has(registrable(site)) || SHARED_HOSTS.has(registrable(emailDomain)) || FREE_MAIL.has(emailDomain)) return false;
  if (emailDomain === site || emailDomain.endsWith("." + site)) return true;
  // careers.acme.com page publishing jobs@acme.com: allowed when the email domain is the parent registrable domain.
  return site.endsWith("." + emailDomain) && registrable(emailDomain) === emailDomain;
}

/** A company URL is only trusted if its brand label equals the normalized company name. */
export function siteMatchesCompany(site: string, company: string): boolean {
  const label = registrable(site).split(".")[0].replace(/[^a-z0-9]/g, "");
  const compact = normCompany(company).replace(/[^a-z0-9]/g, "");
  return label.length >= 3 && label === compact;
}

/**
 * The company's own site, when the posting itself names it: a URL or an e-mail domain in the job text whose
 * brand label equals the company name (e.g. "Tebra ... contacts you only from @tebra.com"). Nothing is
 * guessed: a domain that does not appear in the text is never returned. Job boards / ATS hosts are ignored.
 */
export function siteFromJobText(company: string, text: string | null | undefined): string | null {
  if (!text || !normCompany(company)) return null;
  const hosts = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(m[1].toLowerCase());
  for (const m of text.matchAll(/@\s?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b/gi)) hosts.add(m[1].toLowerCase());
  for (const m of text.matchAll(/\bwww\.([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b/gi)) hosts.add(m[1].toLowerCase());
  for (const h of hosts) {
    const site = siteHost(h);
    if (!site) continue;
    const reg = registrable(site);
    if (SHARED_HOSTS.has(reg) || FREE_MAIL.has(reg)) continue;
    if (siteMatchesCompany(reg, company)) return `https://${reg}`;
  }
  return null;
}

export function isRoleAddress(email: string): boolean {
  const [local, domain] = email.toLowerCase().split("@");
  return !!local && !!domain && ROLE_LOCAL_PARTS.has(local);
}

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
export function extractEmails(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(EMAIL_RE)) found.add(m[0].toLowerCase().replace(/[.]+$/, ""));
  return [...found];
}

// --- robots.txt -------------------------------------------------------------
export function robotsAllows(robots: string, path: string): boolean {
  const lines = robots.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim()).filter(Boolean);
  const groups: { agents: string[]; rules: { allow: boolean; pat: string }[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const l of lines) {
    const i = l.indexOf(":");
    if (i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase();
    const v = l.slice(i + 1).trim();
    if (k === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if ((k === "allow" || k === "disallow") && cur) {
      lastWasAgent = false;
      if (v) cur.rules.push({ allow: k === "allow", pat: v });
    } else lastWasAgent = false;
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && "jobhunterbot".includes(a)));
  const star = groups.filter((g) => g.agents.includes("*"));
  const use = (mine.length ? mine : star).flatMap((g) => g.rules);
  let best: { allow: boolean; len: number } | null = null;
  for (const r of use) {
    const re = new RegExp("^" + r.pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(path) && (!best || r.pat.length > best.len || (r.pat.length === best.len && r.allow))) best = { allow: r.allow, len: r.pat.length };
  }
  return best ? best.allow : true;
}

// --- DB cache ---------------------------------------------------------------
export function ensureCompany(db: DB, name: string): void {
  db.prepare("INSERT OR IGNORE INTO companies(name, name_norm, created_at) VALUES (?,?,?)").run(name, normCompany(name), now());
}

export interface DiscoverInput { company: string; companyUrl?: string | null; jobDescription?: string | null; jobUrl?: string | null }
export interface DiscoverResult { email: string; sourceUrl: string }

/**
 * Finds a PUBLICLY PUBLISHED role address (jobs@, careers@ ...) on the company's own site or in the job text.
 * Never guesses or constructs an address. Result is cached in `companies` and re-checked after 30 days.
 */
export async function findPublicHiringEmail(input: DiscoverInput, http: HttpGet = defaultHttp, db: DB = getDb()): Promise<DiscoverResult | null> {
  const norm = normCompany(input.company);
  if (!norm) return null;
  ensureCompany(db, input.company);
  // Without a verified company site there is nothing to trust: never use cached data or job-text addresses.
  const site = input.companyUrl ? siteHost(input.companyUrl) : null;
  if (!site || !siteMatchesCompany(site, input.company)) return null;
  const row = db.prepare("SELECT public_email, email_source_url, email_checked_at, domain FROM companies WHERE name_norm = ?").get(norm) as
    | { public_email: string | null; email_source_url: string | null; email_checked_at: string | null; domain: string | null }
    | undefined;
  // Cache is keyed by (name_norm, domain): another site for the same name never reuses it.
  if (row?.domain === site && row.email_checked_at && Date.now() - Date.parse(row.email_checked_at) < RECHECK_DAYS * 86_400_000) {
    return row.public_email && row.email_source_url && isRoleAddress(row.public_email) ? { email: row.public_email, sourceUrl: row.email_source_url } : null;
  }
  const save = (r: DiscoverResult | null) => {
    db.prepare("UPDATE companies SET domain = ?, public_email = ?, email_source_url = ?, email_checked_at = ? WHERE name_norm = ?").run(site, r?.email ?? null, r?.sourceUrl ?? null, now(), norm);
    return r;
  };
  const accept = (email: string): boolean => {
    if (!isRoleAddress(email)) return false;
    const d = email.split("@")[1];
    return emailDomainOk(d, site);
  };

  // 1. Job description text (only if the address belongs to the company's own domain)
  for (const e of extractEmails(input.jobDescription ?? "")) {
    if (accept(e)) return save({ email: e, sourceUrl: input.jobUrl || `https://${site}/` });
  }
  // 2. Company's own pages, robots.txt respected, hard request budget
  const base = `https://${site}`;
  let used = 0;
  let robots = "";
  try {
    used++;
    const r = await http(`${base}/robots.txt`, { timeoutMs: 8000, userAgent: USER_AGENT });
    if (r.status >= 500 || r.status === 401 || r.status === 403) return save(null);
    if (r.status === 200) robots = r.text;
  } catch {
    return save(null);
  }
  for (const p of PAGES) {
    if (used >= MAX_REQUESTS) break;
    if (!robotsAllows(robots, p)) continue;
    used++;
    try {
      const r = await http(base + p, { timeoutMs: 8000, userAgent: USER_AGENT });
      if (r.status !== 200 || !r.text) continue;
      const finalHost = siteHost(r.url);
      if (!finalHost || registrable(finalHost) !== registrable(site)) continue; // redirected off-site
      for (const e of extractEmails(r.text)) if (accept(e)) return save({ email: e, sourceUrl: r.url });
    } catch {
      /* timeout / network: try the next page */
    }
  }
  return save(null);
}
