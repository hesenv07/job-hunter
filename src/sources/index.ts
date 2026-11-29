import type { JobPosting, SourceId } from "../types.js";
import type { JobSource, SourceContext } from "./types.js";
import { log } from "../core/log.js";
import { discoverBoardsFromJobs, seedBoards } from "./boards.js";
import { remotive } from "./remotive.js";
import { remoteok } from "./remoteok.js";
import { weworkremotely } from "./weworkremotely.js";
import { arbeitnow } from "./arbeitnow.js";
import { himalayas } from "./himalayas.js";
import { jobicy } from "./jobicy.js";
import { hn } from "./hn.js";
import { relocateme } from "./relocateme.js";
import { greenhouse } from "./greenhouse.js";
import { lever } from "./lever.js";
import { ashby } from "./ashby.js";
import { workable } from "./workable.js";
import { smartrecruiters } from "./smartrecruiters.js";

export type { JobSource, SourceContext } from "./types.js";
export { createHttp, type Http } from "./http.js";
export { detectAtsFromUrl, seedBoards, discoverBoardsFromJobs, activeBoards, markBoardResult } from "./boards.js";

export const AGGREGATORS: JobSource[] = [remotive, remoteok, weworkremotely, arbeitnow, himalayas, jobicy, hn, relocateme];
export const ATS_SOURCES: JobSource[] = [greenhouse, lever, ashby, workable, smartrecruiters];
export const ALL_SOURCES: JobSource[] = [...AGGREGATORS, ...ATS_SOURCES];

/** Max ATS board requests per run (politeness cap; one list request per board, throttled per host). */
export const BOARD_FETCH_CAP = 700;

export type PerSource = Record<string, { count: number; ms: number; error?: string }>;

async function runLimited(sources: JobSource[], limit: number, work: (s: JobSource) => Promise<void>): Promise<void> {
  const queue = [...sources];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) await work(s);
    }),
  );
}

/**
 * Run every enabled source. Aggregators first, then board discovery (needs ctx.db),
 * then ATS boards (seeds only when there is no db). One failing source never aborts the run.
 */
export async function fetchAllSources(
  ctx: SourceContext,
  enabled?: Partial<Record<SourceId, boolean>>,
): Promise<{ jobs: JobPosting[]; perSource: PerSource }> {
  const perSource: PerSource = {};
  const byKey = new Map<string, JobPosting>();
  const runCtx: SourceContext = { ...ctx, boardBudget: ctx.boardBudget ?? { remaining: BOARD_FETCH_CAP } };

  const isOn = (s: JobSource) => enabled?.[s.id] !== false;
  const collect = async (s: JobSource) => {
    const t0 = Date.now();
    try {
      const jobs = await s.fetch(runCtx);
      for (const j of jobs) {
        const k = `${j.source}:${j.sourceId}`;
        if (!byKey.has(k)) byKey.set(k, j);
      }
      perSource[s.id] = { count: jobs.length, ms: Date.now() - t0 };
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      log.warn(`source ${s.id} failed: ${msg}`);
      perSource[s.id] = { count: 0, ms: Date.now() - t0, error: msg.slice(0, 200) };
    }
  };

  await runLimited(AGGREGATORS.filter(isOn), 4, collect);

  if (runCtx.db) {
    try {
      seedBoards(runCtx.db);
      const added = discoverBoardsFromJobs(runCtx.db, [...byKey.values()]);
      if (added) log.info(`discovered ${added} new ATS boards from aggregator jobs`);
    } catch (e) {
      log.warn(`board seeding/discovery failed: ${(e as Error).message}`);
    }
  }

  // Different ATS hosts: safe to run concurrently; each is rate-limited per host.
  await runLimited(ATS_SOURCES.filter(isOn), 5, collect);

  return { jobs: [...byKey.values()], perSource };
}
