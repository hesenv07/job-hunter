import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { companyName, runBoards, type BoardRef } from "./ats.js";
import { asArray, asRecord, asString, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import type { Http } from "./http.js";

export function parseGreenhouse(raw: unknown, board: Pick<BoardRef, "slug" | "company">): JobPosting[] {
  const out: JobPosting[] = [];
  for (const item of asArray(asRecord(raw).jobs)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.absolute_url);
    const title = asString(j.title);
    if (!url || !title) continue;
    const pay = asRecord(asArray(j.pay_input_ranges)[0]);
    const min = Number(pay.min_cents) ? Math.round(Number(pay.min_cents) / 100) : null;
    const max = Number(pay.max_cents) ? Math.round(Number(pay.max_cents) / 100) : null;
    out.push(
      makeJob({
        source: "greenhouse",
        sourceId: asString(j.id) || url,
        title,
        company: companyName({ ...board, ats: "greenhouse" }, asString(j.company_name)),
        location: asString(asRecord(j.location).name),
        description: htmlToText(asString(j.content)),
        url,
        applyUrl: url,
        ats: "greenhouse",
        atsCompany: board.slug,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: min || max ? asString(pay.currency_type) || null : null,
        tags: asArray(j.departments).map((d) => asString(asRecord(d).name)).filter(Boolean),
        postedAt: isoDate(asString(j.first_published) || asString(j.updated_at)),
      }),
    );
  }
  return out;
}

async function fetchBoard(http: Http, board: BoardRef): Promise<JobPosting[]> {
  return parseGreenhouse(await http.json(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.slug)}/jobs?content=true`), board);
}

export const greenhouse: JobSource = {
  id: "greenhouse",
  fetch: (ctx: SourceContext) => runBoards(ctx, "greenhouse", fetchBoard),
};
