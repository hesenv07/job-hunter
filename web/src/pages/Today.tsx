import { useState } from "react";
import type { ApplicationRow, Overview, Paged, ReplyRow } from "../../../src/server/api-types";
import { MOCK, post, put } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Bar, Card, Chip, ExtLink, Icon, PageHeader, Postmark, ScoreBadge, StatusChip, fmtDate, fmtDay, fmtMs, type Tone } from "../ui";

const SETUP: { id: keyof Overview["setup"]; label: Key; hint: Key; optional?: boolean }[] = [
  { id: "cv", label: "setup_cv", hint: "setup_cv_hint" },
  { id: "facts", label: "setup_facts", hint: "setup_facts_hint" },
  { id: "gmail", label: "setup_gmail", hint: "setup_gmail_hint" },
  { id: "telegram", label: "setup_telegram", hint: "setup_telegram_hint", optional: true },
  { id: "claude", label: "setup_claude", hint: "setup_claude_hint" },
];

/** Agent state shared by the Today page and the shell rail. */
export function agentState(o: Overview): { tone: "good" | "warn" | "bad" | "info"; label: Key; desc: Key; short: Key } {
  if (o.halted.halted) return { tone: "bad", label: "state_killed", desc: "state_killed_desc", short: "st_killed" };
  if (o.paused) return { tone: "warn", label: "state_paused", desc: "state_paused_desc", short: "st_paused" };
  if (o.dryRun) return { tone: "info", label: "state_dry", desc: "state_dry_desc", short: "st_dry" };
  return { tone: "good", label: "state_running", desc: "state_running_desc", short: "st_running" };
}

interface LlmUsage {
  today: { day: string; total: number; budget: number; calls: number; byStage: Record<string, { calls: number; tokens: number }> };
  days: { day: string; total: number; calls: number }[];
}

const nf = (n: number) => n.toLocaleString("az");
const q = MOCK ? "?mock=1" : "";

function az_stage(k: string): string {
  const key = `stage_${k}` as Key;
  return (t(key) as string | undefined) ?? k;
}

const REPLY_TONE: Record<string, Tone> = { interview: "good", rejection: "bad", auto_ack: "neutral", question: "warn", other: "neutral", bounce: "bad" };

function AiCard() {
  const f = useGet<LlmUsage>("/llm-usage", 30000);
  return (
    <Card title={t("ai_title")} className="ai">
      <Async f={f}>
        {(u) => {
          const { today: d } = u;
          const over = d.budget > 0 && d.total >= d.budget;
          const pct = d.budget > 0 ? d.total / d.budget : 0;
          const rows = Object.entries(d.byStage).sort((a, b) => b[1].tokens - a[1].tokens);
          const max = Math.max(1, d.budget, ...u.days.map((x) => x.total));
          const budgetY = 58 - (d.budget / max) * 54;
          return (
            <>
              <p className="ai-figure">
                <span className="ai-n">{nf(d.total)}</span>
                <span className="ai-of">
                  / {nf(d.budget)} {t("ai_budget")}, {d.calls} {t("ai_calls")}
                </span>
              </p>
              <Bar value={d.total} max={d.budget} tone={over ? "bad" : pct > 0.8 ? "warn" : "info"} label={`${t("ai_title")}: ${nf(d.total)} / ${nf(d.budget)}`} />
              {over && <p className="alert alert-err">{t("ai_over")}</p>}
              {rows.length === 0 ? (
                <p className="muted">{t("ai_none")}</p>
              ) : (
                <table className="table-plain">
                  <thead>
                    <tr>
                      <th>{t("ai_stage")}</th>
                      <th className="num">{t("ai_calls")}</th>
                      <th className="num">{t("ai_tokens")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([k, v]) => (
                      <tr key={k}>
                        <td>{az_stage(k)}</td>
                        <td className="num">{v.calls}</td>
                        <td className="num">{nf(v.tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <h3>{t("ai_last14")}</h3>
              <svg className="spark" viewBox={`0 0 ${u.days.length * 20} 62`} preserveAspectRatio="none" role="img" aria-label={t("ai_last14")}>
                {d.budget > 0 && <line className="spark-budget" x1="0" x2={u.days.length * 20} y1={budgetY} y2={budgetY} />}
                {u.days.map((x, i) => {
                  const h = Math.max(1, (x.total / max) * 54);
                  return (
                    <rect key={x.day} x={i * 20 + 3} y={58 - h} width={14} height={h} rx={1.5} className={i === u.days.length - 1 ? "spark-cur" : "spark-bar"}>
                      <title>{`${x.day}: ${nf(x.total)}`}</title>
                    </rect>
                  );
                })}
              </svg>
              {u.days.length > 0 && (
                <div className="spark-axis">
                  <span>{u.days[0]!.day.slice(5)}</span>
                  <span>{u.days[u.days.length - 1]!.day.slice(5)}</span>
                </div>
              )}
            </>
          );
        }}
      </Async>
    </Card>
  );
}

function Queue({ onChanged }: { onChanged: () => void }) {
  const f = useGet<Paged<ApplicationRow>>("/applications?limit=200&status=needs_founder", 30000);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function mark(id: number, status: string) {
    setBusy(id);
    setErr(null);
    try {
      await post(`/applications/${id}/mark`, { status });
      f.reload();
      onChanged();
    } catch (e) {
      setErr(`${t("mark_failed")}: ${e instanceof Error ? e.message : ""}`);
    } finally {
      setBusy(null);
    }
  }

  const items = f.data?.items ?? [];
  const has = items.length > 0;
  return (
    <section className={`queue ${has ? "airmail" : "queue-clear"}`} aria-labelledby="queue-h">
      <header className="queue-head">
        <span className="queue-count" aria-hidden={!has}>
          {f.data ? items.length : ""}
        </span>
        <div>
          <h2 id="queue-h">{t("queue_title")}</h2>
          <p className="queue-lead">{has ? t("queue_lead") : f.data ? t("queue_empty_hint") : ""}</p>
        </div>
      </header>
      {err && <p className="alert alert-err" role="alert">{err}</p>}
      <Async f={f}>
        {() =>
          !has ? (
            <p className="queue-empty">
              <Icon name="check" /> {t("queue_empty")}
            </p>
          ) : (
            <ol className="queue-list">
              {items.slice(0, 6).map((a) => (
                <li key={a.id} className="queue-item">
                  <ScoreBadge score={a.score} />
                  <div className="qi-main">
                    <div className="qi-title">{a.title}</div>
                    <div className="qi-meta">{[a.company, a.location, fmtDate(a.createdAt)].join(", ")}</div>
                    {a.needsReason && (
                      <p className="qi-reason">
                        <span className="sr-only">{t("needsReason")}: </span>
                        {a.needsReason}
                      </p>
                    )}
                  </div>
                  <div className="qi-actions">
                    <ExtLink href={a.applyUrl ?? a.url} className="btn btn-primary">
                      {t("openForm")} <Icon name="external" />
                    </ExtLink>
                    <button type="button" className="btn" disabled={busy === a.id} onClick={() => void mark(a.id, "submitted")}>
                      {t("markSubmitted")}
                    </button>
                    <button type="button" className="btn btn-quiet" disabled={busy === a.id} onClick={() => void mark(a.id, "skipped")}>
                      {t("markSkipped")}
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )
        }
      </Async>
      <a className="more-link" href={`${q}#/applications`}>
        {t("queue_all")} <Icon name="arrow" size={14} />
      </a>
    </section>
  );
}

function RecentReplies() {
  const f = useGet<Paged<ReplyRow>>("/replies?limit=4", 30000);
  return (
    <Card title={t("replies_recent")} className="recent">
      <Async f={f}>
        {(d) =>
          d.items.length === 0 ? (
            <p className="muted">{t("replies_none")}</p>
          ) : (
            <ul className="inbox-mini">
              {d.items.slice(0, 4).map((r) => {
                const c = r.classification ?? "unknown";
                return (
                  <li key={r.id} className={c === "interview" ? "is-hot" : ""}>
                    <div className="im-top">
                      <strong>{r.company ?? r.fromAddr}</strong>
                      <Chip tone={REPLY_TONE[c] ?? "neutral"}>{t(`cls_${c}` as Key) ?? c}</Chip>
                    </div>
                    <div className="im-sub">{r.summary ?? r.subject}</div>
                    <div className="im-date">{fmtDate(r.receivedAt)}</div>
                  </li>
                );
              })}
            </ul>
          )
        }
      </Async>
      <a className="more-link" href={`${q}#/replies`}>
        {t("replies_all")} <Icon name="arrow" size={14} />
      </a>
    </Card>
  );
}

function Funnel({ s }: { s: NonNullable<Overview["lastRun"]>["stats"] }) {
  const steps: [Key, number | undefined][] = [
    ["s_found", s.found],
    ["s_new", s.newJobs],
    ["s_scored", s.scored],
    ["s_above", s.aboveThreshold],
    ["s_applied", s.applied],
    ["s_dryApplied", s.dryRunApplied],
    ["s_needs", s.needsFounder],
    ["s_emails", s.emailsSent],
    ["s_replies", s.replies],
  ];
  const top = Math.max(1, s.found ?? 1);
  return (
    <ol className="funnel">
      {steps.map(([k, v]) => (
        <li key={k} className={k === "s_needs" && (v ?? 0) > 0 ? "is-needs" : ""}>
          <span className="funnel-l">{t(k)}</span>
          <span className="funnel-track" aria-hidden="true">
            <span style={{ width: `${v ? Math.max(1.5, Math.sqrt(v / top) * 100) : 0}%` }} />
          </span>
          <span className="funnel-n">{v ?? "—"}</span>
        </li>
      ))}
    </ol>
  );
}

export function Today() {
  const ov = useGet<Overview>("/overview", 30000);
  const sum = useGet<{ text: string }>("/summary/today", 30000);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      ov.reload();
    }
  }

  const dateLine = fmtDay(new Date());

  return (
    <>
      <PageHeader title={t("today_title")} lead={dateLine} />
      <Async f={ov}>
        {(o) => {
          const st = agentState(o);
          const killed = o.halted.halted;
          const missing = SETUP.filter((s) => !o.setup[s.id] && !s.optional);
          const ledger: [Key, number, string?][] = [
            ["c_found", o.today.found],
            ["c_applied", o.today.applied],
            ["c_needs", o.today.needsFounder, "needs"],
            ["c_emails", o.today.emailsSent],
            ["c_replies", o.today.replies],
            ["c_interviews", o.today.interviews, "hot"],
          ];
          return (
            <>
              <section className={`control tone-${st.tone}`} aria-label={t("controls_title")}>
                <div className="control-state" role="status">
                  <span className="led" aria-hidden="true" />
                  <div>
                    <div className="control-label">
                      {t(st.short)}
                      {o.runningNow && <span className="running-now">{t("runningNow")}</span>}
                    </div>
                    <div className="control-desc">{t(st.desc)}</div>
                    {killed && o.halted.reason && <div className="control-desc">{o.halted.reason}</div>}
                    <div className="control-next">
                      {t("nextRun")}: <strong>{o.nextRunAt ? fmtDate(o.nextRunAt) : t("nextRunNone")}</strong>
                    </div>
                  </div>
                </div>
                <div className="control-actions">
                  <button type="button" className="btn btn-primary" disabled={busy || o.runningNow || killed} onClick={() => void act(async () => {
                    const r = await post<{ started: boolean; reason?: string }>("/run", { dryRun: true });
                    setMsg(r.started ? t("run_started") : `${t("run_not_started")}: ${r.reason ?? ""}`);
                  })}>
                    <Icon name="play" /> {t("runDry")}
                  </button>
                  <button type="button" className="btn" disabled={busy || o.runningNow || killed} onClick={() => {
                    if (!window.confirm(t("runReal_confirm"))) return;
                    void act(async () => {
                      const r = await post<{ started: boolean; reason?: string }>("/run", { dryRun: false });
                      setMsg(r.started ? t("run_started") : `${t("run_not_started")}: ${r.reason ?? ""}`);
                    });
                  }}>
                    {t("runReal")}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
                    await put("/settings", { paused: !o.paused });
                  })}>
                    <Icon name={o.paused ? "play" : "pause"} /> {o.paused ? t("resume") : t("pause")}
                  </button>
                  <button
                    type="button"
                    className={`btn ${killed ? "" : "btn-danger"}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(killed ? t("kill_confirm_off") : t("kill_confirm_on")))
                        void act(() => post("/kill", { on: !killed }));
                    }}
                  >
                    <Icon name="power" /> {killed ? t("kill_toggle_off") : t("kill_toggle_on")}
                  </button>
                </div>
                {msg && (
                  <p className="control-msg" role="alert">
                    {msg}
                  </p>
                )}
              </section>

              {missing.length > 0 && (
                <section className="alert alert-warn setup-alert" aria-labelledby="setup-h">
                  <Icon name="alert" />
                  <div className="alert-body">
                    <h2 id="setup-h">{t("setup_incomplete")}</h2>
                    <ul>
                      {missing.map((s) => (
                        <li key={s.id}>
                          <strong>{t(s.label)}</strong>: {t(s.hint)}
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}

              <section className="ledger" aria-labelledby="ledger-h">
                <h2 id="ledger-h" className="sr-only">{t("ledger_title")}</h2>
                <dl>
                  {ledger.map(([k, v, kind]) => (
                    <div key={k} className={`ledger-cell ${kind === "needs" && v > 0 ? "is-needs" : ""} ${kind === "hot" && v > 0 ? "is-hot" : ""} ${v === 0 ? "is-zero" : ""}`}>
                      <dt>{t(k)}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <div className="today-main">
                <Queue onChanged={ov.reload} />
                <div className="today-side">
                  <Card title={t("summary_title")} className="summary">
                    <Async f={sum}>{(s) => <p className="prewrap summary-text">{s.text}</p>}</Async>
                  </Card>
                  <RecentReplies />
                </div>
              </div>

              <div className="today-lower">
                <Card title={t("lastRun")} className="run">
                  {!o.lastRun ? (
                    <p className="empty">{t("noRun")}</p>
                  ) : (
                    <>
                      <div className="run-head">
                        <Postmark date={o.lastRun.startedAt} label={`Run #${o.lastRun.id}`} />
                        <dl className="run-facts">
                          <div>
                            <dt>{t("mode")}</dt>
                            <dd>{o.lastRun.dryRun ? t("mode_dry") : t("mode_real")}</dd>
                          </div>
                          <div>
                            <dt>{t("status")}</dt>
                            <dd>
                              <StatusChip status={o.lastRun.status} tone={o.lastRun.status === "ok" ? "good" : o.lastRun.status === "error" ? "bad" : "neutral"} />
                            </dd>
                          </div>
                          <div>
                            <dt>{t("started")}</dt>
                            <dd>{fmtDate(o.lastRun.startedAt)}</dd>
                          </div>
                          <div>
                            <dt>{t("finished")}</dt>
                            <dd>{fmtDate(o.lastRun.finishedAt)}</dd>
                          </div>
                        </dl>
                      </div>
                      {o.lastRun.error && <p className="alert alert-err">{o.lastRun.error}</p>}
                      <h3>{t("run_flow")}</h3>
                      <Funnel s={o.lastRun.stats} />
                      {o.lastRun.stats.perSource && (
                        <>
                          <h3>{t("perSource")}</h3>
                          <table className="table-plain">
                            <thead>
                              <tr>
                                <th>{t("source")}</th>
                                <th className="num">{t("count")}</th>
                                <th className="num">{t("duration")}</th>
                                <th>
                                  <span className="sr-only">{t("status")}</span>
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {Object.entries(o.lastRun.stats.perSource).map(([id, s]) => (
                                <tr key={id} className={s.error ? "row-err" : ""}>
                                  <td>{id}</td>
                                  <td className="num">{s.count}</td>
                                  <td className="num">{fmtMs(s.ms)}</td>
                                  <td>{s.error && <span className="err-text">{s.error}</span>}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </>
                      )}
                    </>
                  )}
                </Card>
                <AiCard />
              </div>

              <div className="today-foot">
                <Card title={t("setup_title")} className="setup" aside={missing.length === 0 ? <Chip tone="good">{t("setup_done")}</Chip> : undefined}>
                  <ul className="checklist">
                    {SETUP.map((s) => {
                      const ok = o.setup[s.id];
                      return (
                        <li key={s.id} className={ok ? "ok" : s.optional ? "opt" : "miss"}>
                          <span className="check-mark" aria-hidden="true">
                            <Icon name={ok ? "check" : s.optional ? "minus" : "alert"} size={14} />
                          </span>
                          <span className="check-l">{t(s.label)}</span>
                          <span className="check-s">{ok ? t("setup_ok") : s.optional ? t("setup_optional") : t("setup_missing")}</span>
                          {!ok && <span className="check-h">{t(s.hint)}</span>}
                        </li>
                      );
                    })}
                  </ul>
                </Card>
                <Card title={t("totals_title")} className="totals">
                  <dl className="totals-list">
                    {([
                      ["t_jobs", nf(o.totals.jobs)],
                      ["t_applications", nf(o.totals.applications)],
                      ["t_emails", nf(o.totals.emails)],
                      ["t_replies", nf(o.totals.replies)],
                      ["t_interviews", nf(o.totals.interviews)],
                      ["t_replyRate", `${(o.totals.replyRate * 100).toFixed(1)}%`],
                    ] as [Key, string][]).map(([k, v]) => (
                      <div key={k}>
                        <dt>{t(k)}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              </div>
            </>
          );
        }}
      </Async>
    </>
  );
}
