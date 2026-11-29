import { useState } from "react";
import type { JobRow, Paged } from "../../../src/server/api-types";
import { useDebounced, useGet } from "../hooks";
import { statusLabel, t } from "../i18n";
import { Async, Chip, Collapsible, Empty, ExtLink, Icon, PageHeader, Pager, ScoreBadge, StatusChip, fmtDate, type Tone } from "../ui";

const STATUSES = ["new", "scored", "below_threshold", "ineligible", "applied", "needs_founder", "skipped", "duplicate", "blacklisted"];
export const SOURCES = ["remotive", "remoteok", "weworkremotely", "arbeitnow", "himalayas", "jobicy", "hn", "relocateme", "greenhouse", "lever", "ashby", "workable", "smartrecruiters", "manual"];
const LIMIT = 25;

function jobTone(s: string): Tone {
  if (s === "applied") return "good";
  if (s === "needs_founder") return "warn";
  if (s === "scored" || s === "new") return "info";
  return "neutral";
}

export function Jobs() {
  const [q, setQ] = useState("");
  const [minScore, setMin] = useState(0);
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const dm = useDebounced(minScore, 200);

  const p = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (dq) p.set("q", dq);
  if (dm > 0) p.set("minScore", String(dm));
  if (status) p.set("status", status);
  if (source) p.set("source", source);
  const f = useGet<Paged<JobRow>>(`/jobs?${p}`);
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setOffset(0);
  };

  return (
    <>
      <PageHeader title={t("jobs_title")} lead={f.data ? `${f.data.total.toLocaleString("az")} ${t("jobs_total")}` : undefined} />
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          {t("f_search")}
          <input type="search" value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        </label>
        <label>
          <span>
            {t("f_minScore")}: <strong>{minScore}</strong>
          </span>
          <input type="range" min={0} max={100} step={5} value={minScore} onChange={(e) => reset(setMin)(Number(e.target.value))} />
        </label>
        <label>
          {t("f_status")}
          <select value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
            <option value="">{t("all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("f_source")}
          <select value={source} onChange={(e) => reset(setSource)(e.target.value)}>
            <option value="">{t("all")}</option>
            {SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </form>
      <Async f={f}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty filtered={!!(dq || dm || status || source)} />
          ) : (
            <>
              <div className="table-wrap">
                <table className="jobs">
                  <thead>
                    <tr>
                      <th>{t("col_score")}</th>
                      <th>{t("col_title")}</th>
                      <th>{t("col_location")}</th>
                      <th>{t("col_source")}</th>
                      <th>{t("col_status")}</th>
                      <th>{t("col_links")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((j) => (
                      <tr key={j.id}>
                        <td data-label={t("col_score")} className="td-score">
                          <ScoreBadge score={j.score} />
                        </td>
                        <td data-label={t("col_title")} className="td-title">
                          <div className="job-title">{j.title}</div>
                          <div className="job-sub">
                            <span className="sr-only">{t("col_company")}: </span>
                            {j.company}
                            {j.salary && <>, {j.salary}</>}
                          </div>
                          <Collapsible label={t("reasons")}>
                            {j.scoreReasons.length === 0 ? (
                              <span className="muted">{t("noReasons")}</span>
                            ) : (
                              <ul>
                                {j.scoreReasons.map((r, i) => (
                                  <li key={i}>{r}</li>
                                ))}
                              </ul>
                            )}
                          </Collapsible>
                        </td>
                        <td data-label={t("col_location")}>
                          <div>{j.location}</div>
                          {(j.remote || j.relocation) && (
                            <div className="chips" style={{ marginTop: 4 }}>
                              {j.remote && <Chip tone="info">{t("remote")}</Chip>}
                              {j.relocation && <Chip tone="info">{t("relocation")}</Chip>}
                            </div>
                          )}
                        </td>
                        <td data-label={t("col_source")}>
                          <div>{j.source}</div>
                          <div className="job-sub">
                            {j.ats && <>{j.ats}, </>}
                            {fmtDate(j.firstSeenAt)}
                          </div>
                        </td>
                        <td data-label={t("col_status")}>
                          <StatusChip status={j.status} tone={jobTone(j.status)} />
                        </td>
                        <td data-label={t("col_links")}>
                          <div className="job-links">
                            <ExtLink href={j.url}>
                              {t("posting")} <Icon name="external" size={13} />
                            </ExtLink>
                            {j.applyUrl && (
                              <ExtLink href={j.applyUrl}>
                                {t("applyLink")} <Icon name="external" size={13} />
                              </ExtLink>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager total={d.total} limit={LIMIT} offset={offset} onChange={setOffset} />
            </>
          )
        }
      </Async>
    </>
  );
}
