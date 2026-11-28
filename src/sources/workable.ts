// Workable: the public widget endpoint works
//   GET https://apply.workable.com/api/v1/widget/accounts/<slug>?details=true
// (the v3 jobs endpoint is POST-only and returns no description, so it is not used).
import type { JobPosting } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { companyName, runBoards, type BoardRef } from "./ats.js";
import { asArray, asRecord, asString, htmlToText, isoDate, makeJob, safeHttpUrl } from "./util.js";
import type { Http } from "./http.js";

export function parseWorkable(raw: unknown, board: Pick<BoardRef, "slug" | "company">): JobPosting[] {
  const root = asRecord(raw);
  const out: JobPosting[] = [];
  for (const item of asArray(root.jobs)) {
    const j = asRecord(item);
    const url = safeHttpUrl(j.shortlink) ?? safeHttpUrl(j.url);
    const title = asString(j.title);
    if (!url || !title) continue;
    const location = [asString(j.city), asString(j.state), asString(j.country)].filter(Boolean).join(", ");
    out.push(
      makeJob({
        source: "workable",
        sourceId: asString(j.shortcode) || url,
        title,
        company: companyName({ ...board, ats: "workable" }, asString(root.name)),
        location,
        remote: j.telecommuting === true ? true : undefined,
        description: htmlToText(asString(j.description)),
        url,
        applyUrl: safeHttpUrl(j.application_url) ?? url,
        ats: "workable",
        atsCompany: board.slug,
        tags: [asString(j.department), asString(j.function), asString(j.employment_type)].filter(Boolean),
        postedAt: isoDate(asString(j.published_on) || asString(j.created_at)),
      }),
    );
  }
  return out;
}

async function fetchBoard(http: Http, board: BoardRef): Promise<JobPosting[]> {
  return parseWorkable(await http.json(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(board.slug)}?details=true`), board);
}

export const workable: JobSource = {
  id: "workable",
  fetch: (ctx: SourceContext) => runBoards(ctx, "workable", fetchBoard),
};
