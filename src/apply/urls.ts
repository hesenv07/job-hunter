import type { ApplyJob } from "./types.js";

/** Loopback hosts are only used by local test fixtures. */
export function isLoopback(u: URL): boolean {
  return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
}

/** Loopback form URLs are honoured only in tests (JOB_HUNTER_TEST_LOOPBACK=1). */
export const loopbackAllowed = (): boolean => process.env.JOB_HUNTER_TEST_LOOPBACK === "1";

const HOST_ALLOW: Record<string, RegExp> = {
  greenhouse: /(^|\.)greenhouse\.io$/,
  lever: /^jobs(\.eu)?\.lever\.co$/,
  ashby: /^jobs\.ashbyhq\.com$/,
  workable: /^apply\.workable\.com$/,
};

/** True when the URL is on the ATS's own host (or loopback while testing). http(s) only. */
export function isAllowedAtsUrl(ats: string | null | undefined, raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol === "about:" ) return true;
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u) && loopbackAllowed())) return false;
  if (isLoopback(u)) return loopbackAllowed();
  return !!ats && !!HOST_ALLOW[ats] && HOST_ALLOW[ats].test(u.hostname);
}

function parse(s: string | null | undefined): URL | null {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch { return null; }
}

const slugOk = (s: string | null | undefined): s is string => !!s && /^[A-Za-z0-9._-]{1,100}$/.test(s);

function greenhouse(job: ApplyJob, u: URL | null): string | null {
  let slug: string | null = null;
  let id: string | null = null;
  if (u && /(^|\.)greenhouse\.io$/.test(u.hostname)) {
    const m = u.pathname.match(/^\/([^/]+)\/jobs\/(\d+)/);
    if (m) { slug = m[1]; id = m[2]; }
    slug ??= u.searchParams.get("for");
    id ??= u.searchParams.get("token") ?? u.searchParams.get("gh_jid");
  }
  if (u) id ??= u.searchParams.get("gh_jid");
  slug ??= job.atsCompany;
  if (!slugOk(slug) || !id || !/^\d+$/.test(id)) return null;
  // Boards that live on the company's own careers site (?gh_jid=) redirect job-boards.greenhouse.io/<slug>/jobs/<id>
  // off the ATS host; the embeddable form stays on greenhouse.io and is the same application.
  if (u && !/(^|\.)greenhouse\.io$/.test(u.hostname)) return `https://job-boards.greenhouse.io/embed/job_app?for=${slug}&token=${id}`;
  return `https://job-boards.greenhouse.io/${slug}/jobs/${id}`;
}

function lever(job: ApplyJob, u: URL | null): string | null {
  if (!u || !/(^|\.)lever\.co$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{20,})/i);
  if (!m || !slugOk(m[1])) return null;
  return `https://${u.hostname}/${m[1]}/${m[2]}/apply`;
}

function ashby(job: ApplyJob, u: URL | null): string | null {
  if (!u || !/(^|\.)ashbyhq\.com$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{20,})/i);
  if (!m || !slugOk(m[1])) return null;
  return `https://jobs.ashbyhq.com/${m[1]}/${m[2]}/application`;
}

function workable(job: ApplyJob, u: URL | null): string | null {
  if (!u || !/(^|\.)workable\.com$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/j\/([A-Za-z0-9]+)/);
  if (!m || !slugOk(m[1])) return null;
  return `https://apply.workable.com/${m[1]}/j/${m[2]}/apply/`;
}

/**
 * The direct application-form URL for a job, or null. Only known ATS hosts are accepted (plus
 * loopback for local fixtures) so the form filler can never be pointed at an arbitrary site.
 */
export function resolveFormUrl(job: ApplyJob): string | null {
  const ap = parse(job.applyUrl);
  if (ap && isLoopback(ap)) return loopbackAllowed() && job.ats ? ap.toString() : null;
  const candidates = [ap, parse(job.url)];
  for (const c of candidates) {
    const out = job.ats === "greenhouse" ? greenhouse(job, c)
      : job.ats === "lever" ? lever(job, c)
      : job.ats === "ashby" ? ashby(job, c)
      : job.ats === "workable" ? workable(job, c)
      : null;
    if (out) return out;
  }
  return null;
}
