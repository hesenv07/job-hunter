import { describe, expect, it, vi } from "vitest";
import { createHttp, HttpError, isAllowed, parseRobots, RobotsDisallowedError, USER_AGENT } from "../../src/sources/http.js";

function res(status: number, body = "{}", headers: Record<string, string> = {}) {
  return new Response(body, { status, headers });
}
function harness(responses: (Response | Error)[], extra = {}) {
  const sleeps: number[] = [];
  let t = 0;
  const fetchImpl = vi.fn(async () => {
    const r = responses.shift();
    if (!r) throw new Error("unexpected extra fetch");
    if (r instanceof Error) throw r;
    return r;
  });
  const http = createHttp({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep: async (ms) => void (sleeps.push(ms), (t += ms)),
    now: () => t,
    minIntervalMs: 1000,
    backoffBaseMs: 500,
    ...extra,
  });
  return { http, fetchImpl, sleeps };
}

describe("http", () => {
  it("sends the identifying User-Agent and parses JSON", async () => {
    const { http, fetchImpl } = harness([res(200, '{"a":1}')]);
    expect(await http.json("https://example.com/x")).toEqual({ a: 1 });
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe(USER_AGENT);
  });

  it("retries 5xx with exponential backoff then succeeds", async () => {
    const { http, fetchImpl, sleeps } = harness([res(503), res(500), res(200, "ok")], { minIntervalMs: 0 });
    expect(await http.text("https://example.com/x")).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it("gives up after 2 retries", async () => {
    const { http, fetchImpl } = harness([res(500), res(500), res(500)]);
    await expect(http.text("https://example.com/x")).rejects.toMatchObject({ status: 500 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("honours Retry-After on 429", async () => {
    const { http, sleeps } = harness([res(429, "", { "retry-after": "3" }), res(200, "fine")]);
    expect(await http.text("https://example.com/x")).toBe("fine");
    expect(sleeps).toContain(3000);
  });

  it("caps an absurd Retry-After", async () => {
    const { http, sleeps } = harness([res(429, "", { "retry-after": "99999" }), res(200, "fine")]);
    await http.text("https://example.com/x");
    expect(Math.max(...sleeps)).toBe(30_000);
  });

  it("does not retry 4xx and does not leak query strings in errors", async () => {
    const { http, fetchImpl } = harness([res(404)]);
    const err = await http.text("https://example.com/x?token=SECRET").catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(404);
    expect(err.message).not.toContain("SECRET");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries network errors, then reports status 0", async () => {
    const { http } = harness([new Error("boom"), new Error("boom"), new Error("boom")]);
    await expect(http.text("https://example.com/x")).rejects.toMatchObject({ status: 0 });
  });

  it("spaces requests to the same host by the minimum interval", async () => {
    const { http, sleeps } = harness([res(200), res(200), res(200)]);
    await Promise.all([http.text("https://example.com/a"), http.text("https://example.com/b"), http.text("https://example.com/c")]);
    expect(sleeps.length).toBe(2);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(2000); // 3 requests, 1s apart
  });

  it("does not delay different hosts against each other", async () => {
    const { http, sleeps } = harness([res(200), res(200)]);
    await Promise.all([http.text("https://a.example.com/x"), http.text("https://b.example.com/x")]);
    expect(sleeps).toEqual([]);
  });
});

describe("robots.txt", () => {
  const body = `User-agent: *\nDisallow: /api/\nDisallow: /private\nAllow: /private/public\n\nUser-agent: BadBot\nDisallow: /\n`;
  it("parses wildcard group and longest-match precedence", () => {
    const rules = parseRobots(body, USER_AGENT);
    expect(isAllowed(rules, "/jobs/1")).toBe(true);
    expect(isAllowed(rules, "/api/x")).toBe(false);
    expect(isAllowed(rules, "/private/a")).toBe(false);
    expect(isAllowed(rules, "/private/public/a")).toBe(true);
  });
  it("prefers a group that names us", () => {
    const rules = parseRobots(`User-agent: *\nAllow: /\n\nUser-agent: JobHunter\nDisallow: /secret$\n`, USER_AGENT);
    expect(isAllowed(rules, "/secret")).toBe(false);
    expect(isAllowed(rules, "/secret/x")).toBe(true);
  });
  it("supports wildcards", () => {
    const rules = parseRobots(`User-agent: *\nDisallow: /*edit?token=\n`, USER_AGENT);
    expect(isAllowed(rules, "/jobs/1/edit?token=abc")).toBe(false);
    expect(isAllowed(rules, "/jobs/1")).toBe(true);
  });

  it("skips disallowed URLs and caches robots per host", async () => {
    const { http, fetchImpl } = harness([res(200, body), res(200, "page")]);
    await expect(http.text("https://example.com/api/x", { robots: true })).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(await http.text("https://example.com/jobs", { robots: true })).toBe("page");
    expect(fetchImpl).toHaveBeenCalledTimes(2); // robots.txt once + the page
  });

  it("treats a missing robots.txt as allow-all, an unreachable one as disallow", async () => {
    const a = harness([res(404), res(200, "page")]);
    expect(await a.http.text("https://example.com/x", { robots: true })).toBe("page");
    const b = harness([res(500), res(500), res(500)]);
    await expect(b.http.text("https://example.com/x", { robots: true })).rejects.toBeInstanceOf(RobotsDisallowedError);
  });
});
