// Polite HTTP client for job sources: identifying User-Agent, per-host minimum
// interval, timeout, bounded retries with backoff (honours Retry-After) and a
// small robots.txt checker for HTML/RSS endpoints.
import { log } from "../core/log.js";

export const USER_AGENT = "JobHunter/0.1 (+https://github.com/hesenv07/job-hunter; personal job search)";

export interface HttpOptions {
  /** Default minimum gap between two requests to the same host. */
  minIntervalMs?: number;
  /** Per-host overrides (hostname -> ms). */
  hostIntervalMs?: Record<string, number>;
  timeoutMs?: number;
  /** Retries after the first attempt (429/5xx/network). */
  retries?: number;
  /** Backoff base: delay = base * 2^attempt. */
  backoffBaseMs?: number;
  /** Never wait longer than this for a Retry-After header. */
  maxRetryAfterMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  userAgent?: string;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Consult robots.txt first (use for HTML/RSS; documented public APIs may skip). */
  robots?: boolean;
  timeoutMs?: number;
}

export class HttpError extends Error {
  constructor(public status: number, public url: string, message?: string) {
    super(message ?? `HTTP ${status} for ${safeUrl(url)}`);
    this.name = "HttpError";
  }
}
export class RobotsDisallowedError extends Error {
  constructor(public url: string) {
    super(`robots.txt disallows ${safeUrl(url)}`);
    this.name = "RobotsDisallowedError";
  }
}

/** Strip query strings from URLs before logging/errors (they may carry tokens). */
function safeUrl(u: string): string {
  try {
    const p = new URL(u);
    return `${p.origin}${p.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

export interface Http {
  text(url: string, opts?: RequestOptions): Promise<string>;
  json<T = unknown>(url: string, opts?: RequestOptions): Promise<T>;
  postJson<T = unknown>(url: string, body: unknown, opts?: RequestOptions): Promise<T>;
  robotsAllowed(url: string): Promise<boolean>;
}

const DEFAULT_HOST_INTERVALS: Record<string, number> = {
  // Public board APIs built for polling: a bit faster, still polite.
  "boards-api.greenhouse.io": 400,
  "api.lever.co": 400,
  "api.ashbyhq.com": 400,
  "api.smartrecruiters.com": 500,
  "apply.workable.com": 800,
  "hn.algolia.com": 300,
};

export function createHttp(options: HttpOptions = {}): Http {
  const minInterval = options.minIntervalMs ?? 1000;
  const hostIntervals = { ...DEFAULT_HOST_INTERVALS, ...(options.hostIntervalMs ?? {}) };
  const timeoutMs = options.timeoutMs ?? 20_000;
  const retries = options.retries ?? 2;
  const backoffBase = options.backoffBaseMs ?? 1000;
  const maxRetryAfter = options.maxRetryAfterMs ?? 30_000;
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const ua = options.userAgent ?? USER_AGENT;

  // Next free slot per host; reserving a slot synchronously keeps concurrent callers spaced.
  const nextSlot = new Map<string, number>();
  const robotsCache = new Map<string, Promise<RobotsRules | null>>();

  async function throttle(host: string): Promise<void> {
    const interval = hostIntervals[host] ?? minInterval;
    const t = now();
    const slot = Math.max(t, nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + interval);
    if (slot > t) await sleep(slot - t);
  }

  function retryDelay(res: Response | null, attempt: number): number {
    const ra = res?.headers.get("retry-after");
    if (ra) {
      const secs = Number(ra);
      let ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(ra) - now();
      if (!Number.isFinite(ms) || ms < 0) ms = 0;
      return Math.min(ms, maxRetryAfter);
    }
    return Math.min(backoffBase * 2 ** attempt, maxRetryAfter);
  }

  async function request(url: string, init: RequestInit, opts: RequestOptions = {}): Promise<Response> {
    const host = new URL(url).hostname;
    if (opts.robots && !(await robotsAllowed(url))) throw new RobotsDisallowedError(url);
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      await throttle(host);
      let res: Response | null = null;
      try {
        res = await doFetch(url, {
          ...init,
          headers: { "User-Agent": ua, Accept: "application/json, text/xml, text/html;q=0.8, */*;q=0.5", ...(init.headers as Record<string, string> | undefined), ...(opts.headers ?? {}) },
          signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
          redirect: "follow",
        });
      } catch (e) {
        lastErr = e;
        if (attempt < retries) {
          await sleep(retryDelay(null, attempt));
          continue;
        }
        throw new HttpError(0, url, `network error or timeout for ${safeUrl(url)}`);
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new HttpError(res.status, url);
        if (attempt < retries) {
          const d = retryDelay(res, attempt);
          await res.arrayBuffer().catch(() => undefined); // free the socket
          log.warn(`http ${res.status} ${safeUrl(url)}; retry in ${d}ms`);
          await sleep(d);
          continue;
        }
        throw lastErr;
      }
      if (!res.ok) throw new HttpError(res.status, url);
      return res;
    }
    throw lastErr instanceof Error ? lastErr : new HttpError(0, url);
  }

  async function loadRobots(origin: string): Promise<RobotsRules | null> {
    try {
      const res = await request(`${origin}/robots.txt`, { method: "GET" });
      return parseRobots(await res.text(), ua);
    } catch (e) {
      if (e instanceof HttpError && e.status >= 400 && e.status < 500) return { rules: [] }; // no robots => allowed
      return null; // unreachable/5xx => be conservative, treat as disallowed this run
    }
  }

  async function robotsAllowed(url: string): Promise<boolean> {
    const u = new URL(url);
    let p = robotsCache.get(u.origin);
    if (!p) {
      p = loadRobots(u.origin);
      robotsCache.set(u.origin, p);
    }
    const rules = await p;
    if (!rules) return false;
    return isAllowed(rules, u.pathname + u.search);
  }

  return {
    async text(url, opts) {
      return (await request(url, { method: "GET" }, opts)).text();
    },
    async json<T>(url: string, opts?: RequestOptions) {
      const res = await request(url, { method: "GET", headers: { Accept: "application/json" } }, opts);
      try {
        return (await res.json()) as T;
      } catch {
        throw new HttpError(res.status, url, `invalid JSON from ${safeUrl(url)}`);
      }
    },
    async postJson<T>(url: string, body: unknown, opts?: RequestOptions) {
      const res = await request(
        url,
        { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Accept: "application/json" } },
        opts,
      );
      try {
        return (await res.json()) as T;
      } catch {
        throw new HttpError(res.status, url, `invalid JSON from ${safeUrl(url)}`);
      }
    },
    robotsAllowed,
  };
}

// ---------------------------------------------------------------- robots.txt

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}
export interface RobotsRules {
  rules: RobotsRule[];
}

/** Parse robots.txt; picks the group that names our agent token, else "*". */
export function parseRobots(body: string, userAgent: string): RobotsRules {
  const token = userAgent.split(/[\/\s]/)[0].toLowerCase();
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let cur: { agents: string[]; rules: RobotsRule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      lastWasAgent = false;
      if (val) cur.rules.push({ allow: key === "allow", pattern: val });
    } else {
      lastWasAgent = false;
    }
  }
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes("*"));
  return { rules: chosen.flatMap((g) => g.rules) };
}

function patternToRegex(p: string): RegExp {
  const anchored = p.endsWith("$");
  const body = (anchored ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp("^" + body + (anchored ? "$" : ""));
}

/** Longest matching pattern wins; Allow beats Disallow on ties; no match => allowed. */
export function isAllowed(rules: RobotsRules, pathAndQuery: string): boolean {
  let best: RobotsRule | null = null;
  for (const r of rules.rules) {
    if (patternToRegex(r.pattern).test(pathAndQuery)) {
      if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
    }
  }
  return best ? best.allow : true;
}
