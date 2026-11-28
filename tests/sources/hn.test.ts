import { describe, expect, it } from "vitest";
import { parseHnComment, parseHnThread, hn } from "../../src/sources/hn.js";
import { fakeHttp, fixtureJson } from "./helpers.js";

describe("hn who is hiring", () => {
  const thread = fixtureJson("hn-thread.json") as { children: unknown[] };
  const jobs = parseHnThread(thread);

  it("keeps only top-level comments with a pipe header", () => {
    expect(jobs.map((j) => j.sourceId)).toEqual(["1", "2"]);
  });

  it("parses company | role | location | flags", () => {
    expect(jobs[0]).toMatchObject({
      source: "hn",
      company: "Acme Example",
      title: "Senior Backend Engineer",
      location: "Berlin, Germany",
      remote: true,
      relocation: true,
      url: "https://news.ycombinator.com/item?id=1",
      companyUrl: "https://acme.example.com/",
      applyUrl: "https://boards.greenhouse.io/acmeexample/jobs/12345",
      ats: "greenhouse",
      atsCompany: "acmeexample",
      postedAt: "2026-11-02T10:00:00.000Z",
    });
    expect(jobs[0].description).toContain("Stack: Go, Postgres.");
    expect(jobs[0].description).not.toContain("&#x2F;");
  });

  it("reads explicit negatives", () => {
    expect(jobs[1]).toMatchObject({ company: "Globex", title: "Machine Learning Engineer", relocation: false, remote: true });
    expect(jobs[1].location).toBe("Remote (EU)");
  });

  it("rejects non-postings and null text", () => {
    expect(parseHnComment({ id: 3, text: "Just chatting<p>bye" })).toBeNull();
    expect(parseHnComment({ id: 4, text: null })).toBeNull();
    expect(parseHnComment(null)).toBeNull();
  });

  it("finds the latest hiring thread and fetches its comments", async () => {
    const http = fakeHttp({
      "https://hn.algolia.com/api/v1/search_by_date": {
        hits: [
          { objectID: "2", title: "Ask HN: Who wants to be hired? (November 2026)" },
          { objectID: "50338728", title: "Ask HN: Who is hiring? (November 2026)" },
          { objectID: "1", title: "Ask HN: Who is hiring? (October 2026)" },
        ],
      },
      "https://hn.algolia.com/api/v1/items/50338728": thread,
    });
    const out = await hn.fetch({ http, searchTerms: [] });
    expect(out).toHaveLength(2);
    expect(http.calls[1]).toBe("https://hn.algolia.com/api/v1/items/50338728");
  });

  it("returns [] when no thread is found", async () => {
    const http = fakeHttp({ "https://hn.algolia.com/api/v1/search_by_date": { hits: [] } });
    expect(await hn.fetch({ http, searchTerms: [] })).toEqual([]);
  });
});
