import { useState } from "react";
import type { JobRow, Paged } from "../../../src/server/api-types";
import { useDebounced, useGet } from "../hooks";
import { t } from "../i18n";
import { Async, Chip, Collapsible, Empty, ExtLink, PageHeader, Pager, ScoreBadge, fmtDate } from "../ui";

const STATUSES = ["new", "scored", "below_threshold", "ineligible", "applied", "needs_founder", "skipped", "duplicate", "blacklisted"];
export const SOURCES = ["remotive", "remoteok", "weworkremotely", "arbeitnow", "himalayas", "jobicy", "hn", "relocateme", "greenhouse", "lever", "ashby", "workable", "smartrecruiters", "manual"];
const LIMIT = 25;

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
      <PageHeader title={t("jobs_title")} />
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          {t("f_search")}
          <input type="search" value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        </label>
        <label>
          {t("f_minScore")}: <strong>{minScore}</strong>
          <input type="range" min={0} max={100} step={5} value={minScore} onChange={(e) => reset(setMin)(Number(e.target.value))} />
        </label>
        <label>
          {t("f_status")}
          <select value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
            <option value="">{t("all")}</option>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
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
                      <th>{t("col_company")}</th>
                      <th>{t("col_location")}</th>
                      <th>{t("col_source")}</th>
                      <th>{t("col_status")}</th>
                      <th>{t("col_links")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((j) => (
                      <tr key={j.id}>
                        <td data-label={t("col_score")}>
                          <ScoreBadge score={j.score} />
                        </td>
                        <td data-label={t("col_title")}>
                          <strong>{j.title}</strong>
                          {j.salary && <div className="muted">{j.salary}</div>}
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
                        <td data-label={t("col_company")}>{j.company}</td>
                        <td data-label={t("col_location")}>
                          {j.location}{" "}
                          {j.remote && <Chip tone="info">{t("remote")}</Chip>} {j.relocation && <Chip tone="info">{t("relocation")}</Chip>}
                        </td>
                        <td data-label={t("col_source")}>
                          {j.source}
                          {j.ats && <div className="muted">{j.ats}</div>}
                          <div className="muted">{fmtDate(j.firstSeenAt)}</div>
                        </td>
                        <td data-label={t("col_status")}>
                          <Chip>{j.status}</Chip>
                        </td>
                        <td data-label={t("col_links")}>
                          <ExtLink href={j.url}>{t("posting")}</ExtLink>
                          {j.applyUrl && (
                            <>
                              {" · "}
                              <ExtLink href={j.applyUrl}>{t("applyLink")}</ExtLink>
                            </>
                          )}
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
