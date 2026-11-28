import { describe, it, expect } from "vitest";
import { createHttp, isPrivateIp } from "../../src/outreach/discover.js";

const opts = { timeoutMs: 1000, userAgent: "t" };
const pub = async () => [{ address: "93.184.216.34" }];

describe("isPrivateIp", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe"])("private: %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });
  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.63.0.1", "2606:4700::1"])("public: %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

function resp(status: number, body = "", headers: Record<string, string> = {}) {
  return new Response(body, { status, headers });
}

describe("createHttp (SSRF guard)", () => {
  it("refuses hosts resolving to private addresses, and IP hosts", async () => {
    let fetched = 0;
    const f = (async () => { fetched++; return resp(200, "x"); }) as unknown as typeof fetch;
    for (const addr of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "::1", "fd00::1"]) {
      const http = createHttp({ fetch: f, lookup: async () => [{ address: "93.184.216.34" }, { address: addr }] });
      await expect(http("https://acme.example/careers", opts)).rejects.toThrow();
    }
    await expect(createHttp({ fetch: f, lookup: pub })("http://127.0.0.1/", opts)).rejects.toThrow();
    expect(fetched).toBe(0);
  });
  it("follows at most 3 same-site redirects, validating every hop", async () => {
    const seen: string[] = [];
    const f = (async (u: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      seen.push(u);
      return resp(302, "", { location: `/r${seen.length}` });
    }) as unknown as typeof fetch;
    await expect(createHttp({ fetch: f, lookup: pub })("https://acme.example/", opts)).rejects.toThrow(/redirects/);
    expect(seen).toHaveLength(4);
  });
  it("refuses redirects to other sites or to hosts that resolve privately", async () => {
    const off = (async () => resp(302, "", { location: "https://evil.example/" })) as unknown as typeof fetch;
    await expect(createHttp({ fetch: off, lookup: pub })("https://acme.example/", opts)).rejects.toThrow();
    const inner = (async () => resp(302, "", { location: "http://metadata.acme.example/" })) as unknown as typeof fetch;
    const lookup = async (h: string) => [{ address: h.startsWith("metadata") ? "169.254.169.254" : "93.184.216.34" }];
    await expect(createHttp({ fetch: inner, lookup })("https://acme.example/", opts)).rejects.toThrow();
  });
  it("caps the body size while streaming", async () => {
    const big = "a".repeat(3_000_000);
    const f = (async () => resp(200, big, { "content-type": "text/html" })) as unknown as typeof fetch;
    const r = await createHttp({ fetch: f, lookup: pub })("https://acme.example/", opts);
    expect(r.status).toBe(200);
    expect(r.text.length).toBeLessThanOrEqual(1_500_000);
    expect(r.text.length).toBeGreaterThan(1_000_000);
  });
});
