// Shared runner for ATS board sources: iterate boards, fetch, filter, track health.
import type { JobPosting } from "../types.js";
import type { SourceContext } from "./types.js";
import type { Http } from "./http.js";
import { activeBoards, markBoardResult, seedBoardList, type BoardAts } from "./boards.js";
import { keepAtsJob } from "./util.js";
import { log } from "../core/log.js";

export interface BoardRef {
  id?: number;
  ats: BoardAts;
  slug: string;
  company: string | null;
}

export type BoardFetcher = (http: Http, board: BoardRef, ctx: SourceContext) => Promise<JobPosting[]>;

/** Hard cap so one source never explodes memory even without maxPerSource. */
const DEFAULT_MAX = 5000;

export async function runBoards(ctx: SourceContext, ats: BoardAts, fetchOne: BoardFetcher): Promise<JobPosting[]> {
  const boards: BoardRef[] = ctx.db ? activeBoards(ctx.db, ats) : seedBoardList(ats);
  const max = ctx.maxPerSource ?? DEFAULT_MAX;
  const out: JobPosting[] = [];
  for (const board of boards) {
    if (out.length >= max) break;
    if (ctx.boardBudget) {
      if (ctx.boardBudget.remaining <= 0) break;
      ctx.boardBudget.remaining--;
    }
    try {
      const jobs = await fetchOne(ctx.http, board, ctx);
      for (const j of jobs) if (keepAtsJob(j, ctx.searchTerms)) out.push(j);
      if (ctx.db && board.id !== undefined) markBoardResult(ctx.db, board.id, true);
    } catch (e) {
      log.warn(`${ats} board "${board.slug}" failed: ${(e as Error).message}`);
      if (ctx.db && board.id !== undefined) markBoardResult(ctx.db, board.id, false);
    }
  }
  return out.slice(0, max);
}

export function companyName(board: BoardRef, fromApi?: string): string {
  return (fromApi && fromApi.trim()) || board.company || board.slug;
}
