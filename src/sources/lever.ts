import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { companyName, runBoards, type BoardRef } from "./ats.js";
import { annualise, asArray, asRecord, asString, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import type { Http } from "./http.js";

export function parseLever(raw: unknown, board: Pick<BoardRef, "slug" | "company">): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(raw)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.hostedUrl);
    const title = asString(j.text);
    if (!url || !title) continue;
    const cat = asRecord(j.categories);
    const locs = asArray(cat.allLocations).map(asString).filter(Boolean);
    const location = locs.length ? locs.join("; ") : asString(cat.location);
    const lists = asArray(j.lists)
      .map(asRecord)
      .map((l) => `${asString(l.text)}\n${htmlToText(asString(l.content), 5000)}`)
      .join("\n");
    const description = [asString(j.descriptionPlain) || htmlToText(asString(j.description)), lists, asString(j.additionalPlain)].filter(Boolean).join("\n").slice(0, 20_000);
    const sr = asRecord(j.salaryRange);
    const interval = asString(sr.interval);
    const per = /hour/i.test(interval) ? "hour" : /month/i.test(interval) ? "month" : "year";
    const min = annualise(Number(sr.min), per);
    const max = annualise(Number(sr.max), per);
    const wp = asString(j.workplaceType).toLowerCase();
    out.push(
      makeJob({
        source: "lever",
        sourceId: asString(j.id) || url,
        title,
        company: companyName({ ...board, ats: "lever" }),
        location,
        remote: wp === "remote" ? true : undefined,
        description,
        url,
        applyUrl: safeHttpUrl(j.applyUrl) ?? url,
        ats: "lever",
        atsCompany: board.slug,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? asString(sr.currency) || null : null,
        tags: [asString(cat.team), asString(cat.department), asString(cat.commitment)].filter(Boolean),
        postedAt: isoDate(j.createdAt),
      }),
    );
  }
  return out;
}

async function fetchBoard(http: Http, board: BoardRef): Promise<JobPosting[]> {
  return parseLever(await http.json(`https://api.lever.co/v0/postings/${encodeURIComponent(board.slug)}?mode=json`), board);
}

export const lever: JobSource = {
  id: "lever",
  fetch: (ctx: SourceContext) => runBoards(ctx, "lever", fetchBoard),
};
