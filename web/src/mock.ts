// Mock data, only used when the URL contains ?mock=1 (see api.ts).
import type { ApplicationRow, AuditRow, CvView, JobRow, ManualLink, OutreachRow, Overview, Paged, ReplyRow, Settings } from "../../src/server/api-types";

const now = Date.now();
const ago = (h: number) => new Date(now - h * 3600_000).toISOString();

const jobs: JobRow[] = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1,
  title: ["Senior Backend Engineer", "Staff Platform Engineer", "Full-stack Developer (TypeScript)", "Engineering Manager"][i % 4]!,
  company: ["Acme GmbH", "Globex", "Initech", "Umbrella", "Hooli"][i % 5]!,
  location: ["Remote - EU", "Berlin, Germany", "Remote - Worldwide", "Lisbon, Portugal"][i % 4]!,
  remote: i % 4 !== 1,
  relocation: i % 3 === 0,
  source: ["remotive", "greenhouse", "lever", "himalayas", "hn"][i % 5]!,
  url: `https://example.com/jobs/${i + 1}`,
  applyUrl: i % 2 ? `https://example.com/apply/${i + 1}` : null,
  ats: i % 2 ? "greenhouse" : null,
  score: 95 - ((i * 7) % 60),
  scoreReasons: ["TypeScript və Node.js uyğun gəlir", "Remote EU: uyğun", i % 3 === 0 ? "Relocation dəstəyi var" : "Maaş göstərilməyib"],
  status: ["scored", "applied", "needs_founder", "new"][i % 4]!,
  salary: i % 3 === 0 ? "€80k–€100k" : null,
  firstSeenAt: ago(i * 3),
}));

const apps: ApplicationRow[] = [
  { id: 1, jobId: 3, title: "Full-stack Developer (TypeScript)", company: "Initech", location: "Remote - EU", method: "ats", status: "needs_founder", dryRun: false, needsReason: "Formada CAPTCHA var, avtomatik doldurmaq mümkün olmadı.", url: "https://example.com/jobs/3", applyUrl: "https://example.com/apply/3", score: 88, coverLetter: "Hörmətli Initech komandası,\n\nTypeScript və Node.js üzrə 8 illik təcrübəmlə sizin komandaya qoşulmaq istəyirəm.", screenshots: ["app1-form.png", "app1-captcha.png"], createdAt: ago(2), submittedAt: null, outcome: null },
  { id: 2, jobId: 5, title: "Senior Backend Engineer", company: "Acme GmbH", location: "Berlin, Germany", method: "ats", status: "submitted", dryRun: false, needsReason: null, url: "https://example.com/jobs/5", applyUrl: "https://example.com/apply/5", score: 91, coverLetter: "Dear Acme team, …", screenshots: ["app2-done.png"], createdAt: ago(30), submittedAt: ago(29), outcome: null },
  { id: 3, jobId: 9, title: "Staff Platform Engineer", company: "Globex", location: "Remote - Worldwide", method: "email", status: "interview", dryRun: false, needsReason: null, url: "https://example.com/jobs/9", applyUrl: null, score: 84, coverLetter: null, screenshots: [], createdAt: ago(80), submittedAt: ago(79), outcome: "interview" },
  { id: 4, jobId: 11, title: "Engineering Manager", company: "Hooli", location: "Remote - EU", method: "ats", status: "dry_run", dryRun: true, needsReason: null, url: "https://example.com/jobs/11", applyUrl: "https://example.com/apply/11", score: 76, coverLetter: "…", screenshots: ["app4-dry.png"], createdAt: ago(5), submittedAt: null, outcome: null },
];

const outreach: OutreachRow[] = [
  { id: 1, company: "Umbrella", toEmail: "careers@umbrella.example", emailSourceUrl: "https://umbrella.example/careers", subject: "Senior Backend Engineer – Jane Doe", body: "Hi,\n\nI found your careers page and would love to talk about backend roles.\n\nBest,\nJane", kind: "initial", status: "sent", dryRun: false, sentAt: ago(26), createdAt: ago(26) },
  { id: 2, company: "Umbrella", toEmail: "careers@umbrella.example", emailSourceUrl: "https://umbrella.example/careers", subject: "Re: Senior Backend Engineer – Jane Doe", body: "Following up on my earlier note…", kind: "followup", status: "queued", dryRun: false, sentAt: null, createdAt: ago(1) },
  { id: 3, company: "Hooli", toEmail: "jobs@hooli.example", emailSourceUrl: "https://hooli.example/about", subject: "Engineering Manager", body: "Dry-run body", kind: "initial", status: "dry_run", dryRun: true, sentAt: null, createdAt: ago(5) },
];

const replies: ReplyRow[] = [
  { id: 1, fromAddr: "recruiter@globex.example", subject: "Interview invitation", receivedAt: ago(12), classification: "interview", summary: "Globex 45 dəqiqəlik görüş təklif edir, cümə günü.", company: "Globex", applicationId: 3, outreachId: null },
  { id: 2, fromAddr: "no-reply@acme.example", subject: "Thanks for applying", receivedAt: ago(28), classification: "auto_ack", summary: "Avtomatik təsdiq məktubu.", company: "Acme GmbH", applicationId: 2, outreachId: null },
  { id: 3, fromAddr: "hr@initech.example", subject: "Unfortunately…", receivedAt: ago(50), classification: "rejection", summary: "Başqa namizədi seçiblər.", company: "Initech", applicationId: null, outreachId: 1 },
  { id: 4, fromAddr: "mailer-daemon@x.example", subject: "Delivery failure", receivedAt: ago(60), classification: "bounce", summary: null, company: null, applicationId: null, outreachId: 2 },
];

const bucket = (key: string, sent: number, r: number, i: number) => ({ key, sent, replies: r, interviews: i, rate: sent ? r / sent : 0 });

const cv: CvView = {
  versions: [{ id: 2, filename: "cv-2026-11.pdf", createdAt: ago(100), active: true }, { id: 1, filename: "cv-2026-09.pdf", createdAt: ago(900), active: false }],
  profile: { fullName: "Jane Doe", headline: "Senior Backend / Platform Engineer", titles: ["Senior Engineer", "Tech Lead"], targetRoles: ["Senior Backend Engineer", "Staff Engineer"], seniority: "senior", yearsExperience: 9, skills: ["typescript", "node.js", "postgresql", "aws", "docker", "react"], primarySkills: ["typescript", "node.js"], languages: [{ language: "English", level: "C1" }], location: "Berlin, Germany", citizenship: ["AZ"], workAuthorization: ["AZ"], needsVisaSponsorship: true, openToRelocation: true, openToRemote: true, education: ["BSc CS"], summary: "…" },
  report: {
    cvVersionId: 2, score: 72, generatedAt: ago(100),
    issues: [
      { severity: "high", category: "metrics", message: "Nailiyyətlərdə rəqəm yoxdur", evidence: "Improved performance of the API", suggestion: "Rəqəm əlavə edin: “latency 40% azaldı”." },
      { severity: "medium", category: "keywords", message: "Kubernetes qeyd olunmayıb", suggestion: "Təcrübəniz varsa, Skills bölməsinə əlavə edin." },
      { severity: "low", category: "formatting", message: "Üç fərqli şrift istifadə olunub", suggestion: "Bir şrift ailəsi seçin." },
    ],
    missingKeywords: [{ keyword: "kubernetes", demandPct: 48 }, { keyword: "terraform", demandPct: 31 }, { keyword: "graphql", demandPct: 22 }],
    feedbackInsights: ["cv-2026-11 versiyası cv-2026-09-dan 2x çox cavab alır.", "Hacker News mənbəsindən cavab nisbəti ən yüksəkdir."],
  },
  feedback: {
    byCvVersion: [bucket("cv-2026-11.pdf", 24, 5, 2), bucket("cv-2026-09.pdf", 31, 3, 0)],
    byRole: [bucket("Senior Backend Engineer", 28, 6, 2), bucket("Staff Engineer", 12, 1, 0)],
    bySource: [bucket("hn", 8, 3, 1), bucket("greenhouse", 22, 3, 1), bucket("remotive", 25, 2, 0)],
    byCountry: [bucket("Germany", 15, 3, 1), bucket("Netherlands", 9, 2, 1)],
    byKeyword: [bucket("typescript", 40, 7, 2)],
  },
};

let settings: Settings = {
  paused: false, dryRun: true, targetRoles: [], extraKeywords: ["distributed systems"], countriesInclude: [], countriesExclude: ["Russia"],
  remote: true, relocation: true, scoreThreshold: 70, minMonthlyUsd: 1500, excludePartTime: false, excludeTitleKeywords: ["sales", "recruiter"], models: { fast: "haiku", smart: "sonnet" }, llmDailyTokenBudget: 150000, llmJobsPerDay: 25, cvReviewEveryDays: 7,
  caps: { applicationsPerDay: 25, emailsPerDay: 12, emailSpacingSeconds: 180, warmupStart: 5, warmupStep: 2, followUpAfterDays: 7, llmScoringPerRun: 30, sameCompanyCooldownDays: 60 },
  blacklist: { companies: ["Evil Corp"], keywords: ["crypto"], countries: [] },
  sources: { remotive: true, remoteok: true, hn: true, lever: false },
  outreachEnabled: true, autoApplyEnabled: true, gmailAddress: "jane.doe@example.com", telegramEnabled: false,
  dashboardPort: 4310, browserChannel: "chrome", scheduleHour: 9, scheduleMinute: 30,
};

const links: ManualLink[] = [{ id: 1, url: "https://www.linkedin.com/jobs/view/123", note: "Maraqlı rol", createdAt: ago(10) }];

const overview: Overview = {
  halted: { halted: false, reason: null }, dryRun: true, paused: false,
  setup: { cv: true, facts: true, gmail: false, telegram: false, claude: true },
  lastRun: { id: 14, startedAt: ago(20), finishedAt: ago(19.8), dryRun: true, status: "ok", error: null, stats: { found: 212, newJobs: 37, scored: 37, aboveThreshold: 9, applied: 0, dryRunApplied: 6, needsFounder: 3, emailsSent: 0, replies: 2, perSource: { remotive: { count: 60, ms: 1400 }, greenhouse: { count: 90, ms: 5200 }, hn: { count: 40, ms: 900 }, lever: { count: 0, ms: 300, error: "HTTP 503" } } } },
  runningNow: false,
  today: { found: 37, applied: 0, needsFounder: 3, emailsSent: 0, replies: 2, interviews: 1 },
  totals: { jobs: 412, applications: 41, emails: 55, replies: 9, interviews: 2, replyRate: 0.094 },
  nextRunAt: new Date(now + 5 * 3600_000).toISOString(),
};

const llmUsage = {
  today: { day: new Date(now).toISOString().slice(0, 10), total: 98400, budget: 150000, calls: 17, byStage: { scoring: { calls: 6, tokens: 61200 }, letter: { calls: 4, tokens: 18900 }, email: { calls: 3, tokens: 9300 }, reply: { calls: 2, tokens: 4100 }, form_map: { calls: 2, tokens: 4900 } } as Record<string, { calls: number; tokens: number }> },
  days: Array.from({ length: 14 }, (_, i) => ({ day: new Date(now - (13 - i) * 86400_000).toISOString().slice(0, 10), total: 40000 + ((i * 37123) % 100000), calls: 6 + (i % 9) })),
};

const audit: AuditRow[] = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, ts: ago(i), action: ["run.start", "apply.dry_run", "email.queued", "score.done"][i % 4]!, target: i % 2 ? `https://example.com/jobs/${i}` : null, dryRun: i % 3 === 0, detail: i % 2 ? { jobId: i, score: 80 } : {} }));

function page<T>(items: T[], params: URLSearchParams): Paged<T> {
  const limit = Number(params.get("limit") ?? 50);
  const offset = Number(params.get("offset") ?? 0);
  return { items: items.slice(offset, offset + limit), total: items.length };
}

export async function mockRequest(method: string, path: string, body?: unknown): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 120));
  const [p, qs = ""] = path.split("?");
  const params = new URLSearchParams(qs);
  const b = (body ?? {}) as Record<string, unknown>;
  if (method === "GET") {
    switch (p) {
      case "/overview": return overview;
      case "/llm-usage": return llmUsage;
      case "/summary/today": return { text: "Bu gün 37 yeni iş tapıldı, 9-u hədd üstündədir. 3 müraciət sizin müdaxilənizi gözləyir. 1 müsahibə dəvəti gəldi (Globex).", html: "" };
      case "/jobs": {
        const q = (params.get("q") ?? "").toLowerCase();
        const min = Number(params.get("minScore") ?? 0);
        const st = params.get("status"); const src = params.get("source");
        return page(jobs.filter((j) => (!q || (j.title + j.company).toLowerCase().includes(q)) && (j.score ?? 0) >= min && (!st || j.status === st) && (!src || j.source === src)), params);
      }
      case "/applications": { const st = params.get("status"); return page(apps.filter((a) => !st || a.status === st), params); }
      case "/outreach": return page(outreach, params);
      case "/replies": return page(replies, params);
      case "/cv": return cv;
      case "/settings": return settings;
      case "/audit": return audit;
      case "/manual-links": return links;
    }
  } else {
    if (p === "/settings") { settings = { ...settings, ...(b as Partial<Settings>) }; return settings; }
    if (p === "/kill") { overview.halted = { halted: !!b.on, reason: b.on ? "Əl ilə dayandırıldı" : null }; return overview.halted; }
    if (p === "/run") return { started: true };
    if (p === "/cv/analyze") return { started: true };
    if (p === "/manual-links") { const l = { id: links.length + 1, url: String(b.url), note: (b.note as string | null) ?? null, createdAt: new Date().toISOString() }; links.unshift(l); return l; }
    if (/^\/applications\/\d+\/mark$/.test(p ?? "")) { const a = apps.find((x) => x.id === Number(p!.split("/")[2])); if (a) a.status = b.status as ApplicationRow["status"]; return a; }
  }
  throw new Error(`mock: no handler for ${method} ${path}`);
}
