import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { companyName, runBoards, type BoardRef } from "./ats.js";
import { annualise, asArray, asRecord, asString, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import type { Http } from "./http.js";

export function parseAshby(raw: unknown, board: Pick<BoardRef, "slug" | "company">): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).jobs)) {
    const j = asRecord(item);
    if (j.isListed === false) continue;
    const url = safeHttpUrl(j.jobUrl);
    const title = asString(j.title);
    if (!url || !title) continue;
    const locs = [asString(j.location), ...asArray(j.secondaryLocations).map((l) => asString(asRecord(l).location))].filter(Boolean);
    const comp = asArray(asRecord(j.compensation).summaryComponents).map(asRecord).find((c) => c.compensationType === "Salary");
    const per = /hour/i.test(asString(comp?.interval)) ? "hour" : /month/i.test(asString(comp?.interval)) ? "month" : "year";
    const min = comp ? annualise(Number(comp.minValue), per) : null;
    const max = comp ? annualise(Number(comp.maxValue), per) : null;
    const remote = j.isRemote === true || asString(j.workplaceType).toLowerCase() === "remote" ? true : undefined;
    out.push(
      makeJob({
        source: "ashby",
        sourceId: asString(j.id) || url,
        title,
        company: companyName({ ...board, ats: "ashby" }),
        location: locs.join("; "),
        remote,
        description: asString(j.descriptionPlain).slice(0, 20_000) || htmlToText(asString(j.descriptionHtml)),
        url,
        applyUrl: safeHttpUrl(j.applyUrl) ?? url,
        ats: "ashby",
        atsCompany: board.slug,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? asString(comp?.currencyCode) || null : null,
        tags: [asString(j.department), asString(j.team), asString(j.employmentType)].filter(Boolean),
        postedAt: isoDate(asString(j.publishedAt)),
      }),
    );
  }
  return out;
}

async function fetchBoard(http: Http, board: BoardRef): Promise<JobPosting[]> {
  return parseAshby(await http.json(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.slug)}?includeCompensation=true`), board);
}

export const ashby: JobSource = {
  id: "ashby",
  fetch: (ctx: SourceContext) => runBoards(ctx, "ashby", fetchBoard),
};
