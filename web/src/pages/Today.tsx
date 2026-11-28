import { useState } from "react";
import type { Overview } from "../../../src/server/api-types";
import { post, put } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Bar, Card, Chip, PageHeader, fmtDate, fmtMs } from "../ui";

const SETUP: { id: keyof Overview["setup"]; label: Key; hint: Key; optional?: boolean }[] = [
  { id: "cv", label: "setup_cv", hint: "setup_cv_hint" },
  { id: "facts", label: "setup_facts", hint: "setup_facts_hint" },
  { id: "gmail", label: "setup_gmail", hint: "setup_gmail_hint" },
  { id: "telegram", label: "setup_telegram", hint: "setup_telegram_hint", optional: true },
  { id: "claude", label: "setup_claude", hint: "setup_claude_hint" },
];

function stateOf(o: Overview): { tone: "good" | "warn" | "bad" | "info"; label: Key; desc: Key } {
  if (o.halted.halted) return { tone: "bad", label: "state_killed", desc: "state_killed_desc" };
  if (o.paused) return { tone: "warn", label: "state_paused", desc: "state_paused_desc" };
  if (o.dryRun) return { tone: "info", label: "state_dry", desc: "state_dry_desc" };
  return { tone: "good", label: "state_running", desc: "state_running_desc" };
}

interface LlmUsage {
  today: { day: string; total: number; budget: number; calls: number; byStage: Record<string, { calls: number; tokens: number }> };
  days: { day: string; total: number; calls: number }[];
}

const nf = (n: number) => n.toLocaleString("az");

function AiCard() {
  const f = useGet<LlmUsage>("/llm-usage", 30000);
  return (
    <Card title={t("ai_title")}>
      <Async f={f}>
        {(u) => {
          const { today: d } = u;
          const over = d.budget > 0 && d.total >= d.budget;
          const pct = d.budget > 0 ? d.total / d.budget : 0;
          const rows = Object.entries(d.byStage).sort((a, b) => b[1].tokens - a[1].tokens);
          const max = Math.max(1, ...u.days.map((x) => x.total));
          return (
            <>
              <p>
                <strong>{nf(d.total)}</strong> / {nf(d.budget)} {t("ai_budget")} · {d.calls} {t("ai_calls")}
              </p>
              <Bar value={d.total} max={d.budget} tone={over ? "bad" : pct > 0.8 ? "warn" : "info"} label={`${t("ai_title")}: ${nf(d.total)} / ${nf(d.budget)}`} />
              {over && <p className="alert alert-err">{t("ai_over")}</p>}
              {rows.length === 0 ? (
                <p className="muted">{t("ai_none")}</p>
              ) : (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table>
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
                </div>
              )}
              <h3>{t("ai_last14")}</h3>
              <svg className="spark" viewBox="0 0 280 60" preserveAspectRatio="none" role="img" aria-label={t("ai_last14")}>
                {u.days.map((x, i) => {
                  const h = Math.max(1, (x.total / max) * 56);
                  return (
                    <rect key={x.day} x={i * 20 + 2} y={58 - h} width={16} height={h} rx={2} className={i === u.days.length - 1 ? "spark-cur" : "spark-bar"}>
                      <title>{`${x.day}: ${nf(x.total)}`}</title>
                    </rect>
                  );
                })}
              </svg>
            </>
          );
        }}
      </Async>
    </Card>
  );
}

function az_stage(k: string): string {
  const key = `stage_${k}` as Key;
  return (t(key) as string | undefined) ?? k;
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

  return (
    <>
      <PageHeader title={t("today_title")} />
      <Async f={ov}>
        {(o) => {
          const st = stateOf(o);
          const killed = o.halted.halted;
          return (
            <>
              <div className={`banner banner-${st.tone}`} role="status">
                <div className="banner-state">{t(st.label)}</div>
                <div>{t(st.desc)}</div>
                {killed && o.halted.reason && <div className="muted-inv">{o.halted.reason}</div>}
                {o.runningNow && <div>{t("runningNow")}</div>}
              </div>

              {msg && (
                <div className="alert alert-err" role="alert">
                  {msg}
                </div>
              )}

              <Card>
                <div className="row wrap">
                  <button
                    type="button"
                    className={`btn ${killed ? "" : "btn-danger"}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(killed ? t("kill_confirm_off") : t("kill_confirm_on")))
                        void act(() => post("/kill", { on: !killed }));
                    }}
                  >
                    {killed ? t("kill_toggle_off") : t("kill_toggle_on")}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
                    await put("/settings", { paused: !o.paused });
                  })}>
                    {o.paused ? t("resume") : t("pause")}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={busy || o.runningNow || killed} onClick={() => void act(async () => {
                    const r = await post<{ started: boolean; reason?: string }>("/run", { dryRun: true });
                    setMsg(r.started ? t("run_started") : `${t("run_not_started")}: ${r.reason ?? ""}`);
                  })}>
                    {t("runDry")}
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
                </div>
                <p className="muted">
                  {t("nextRun")}: {o.nextRunAt ? fmtDate(o.nextRunAt) : t("nextRunNone")}
                </p>
              </Card>

              <Card title={t("counters")}>
                <div className="stats">
                  {([
                    ["c_found", o.today.found],
                    ["c_applied", o.today.applied],
                    ["c_needs", o.today.needsFounder],
                    ["c_emails", o.today.emailsSent],
                    ["c_replies", o.today.replies],
                    ["c_interviews", o.today.interviews],
                  ] as [Key, number][]).map(([k, v]) => (
                    <div className="stat" key={k}>
                      <div className="stat-n">{v}</div>
                      <div className="stat-l">{t(k)}</div>
                    </div>
                  ))}
                </div>
                <h3>{t("totals")}</h3>
                <p className="muted">
                  {t("t_jobs")}: {o.totals.jobs} · {t("t_applications")}: {o.totals.applications} · {t("t_emails")}: {o.totals.emails} ·{" "}
                  {t("t_replies")}: {o.totals.replies} · {t("t_interviews")}: {o.totals.interviews} · {t("t_replyRate")}:{" "}
                  {(o.totals.replyRate * 100).toFixed(1)}%
                </p>
              </Card>

              <Card title={t("setup_title")}>
                <ul className="checklist">
                  {SETUP.map((s) => {
                    const ok = o.setup[s.id];
                    return (
                      <li key={s.id}>
                        <Chip tone={ok ? "good" : s.optional ? "neutral" : "bad"}>{ok ? t("setup_ok") : t("setup_missing")}</Chip>{" "}
                        <strong>{t(s.label)}</strong>
                        {!ok && <div className="muted">{t(s.hint)}</div>}
                      </li>
                    );
                  })}
                </ul>
              </Card>

              <Card title={t("lastRun")}>
                {!o.lastRun ? (
                  <p className="empty">{t("noRun")}</p>
                ) : (
                  <>
                    <p className="muted">
                      #{o.lastRun.id} · {o.lastRun.dryRun ? t("mode_dry") : t("mode_real")} · {t("status")}: <strong>{o.lastRun.status}</strong> ·{" "}
                      {t("started")}: {fmtDate(o.lastRun.startedAt)} · {t("finished")}: {fmtDate(o.lastRun.finishedAt)}
                    </p>
                    {o.lastRun.error && <p className="alert alert-err">{o.lastRun.error}</p>}
                    <div className="stats">
                      {([
                        ["s_found", o.lastRun.stats.found],
                        ["s_new", o.lastRun.stats.newJobs],
                        ["s_scored", o.lastRun.stats.scored],
                        ["s_above", o.lastRun.stats.aboveThreshold],
                        ["s_applied", o.lastRun.stats.applied],
                        ["s_dryApplied", o.lastRun.stats.dryRunApplied],
                        ["s_needs", o.lastRun.stats.needsFounder],
                        ["s_emails", o.lastRun.stats.emailsSent],
                        ["s_replies", o.lastRun.stats.replies],
                      ] as [Key, number | undefined][]).map(([k, v]) => (
                        <div className="stat" key={k}>
                          <div className="stat-n">{v ?? "—"}</div>
                          <div className="stat-l">{t(k)}</div>
                        </div>
                      ))}
                    </div>
                    {o.lastRun.stats.perSource && (
                      <>
                        <h3>{t("perSource")}</h3>
                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>{t("source")}</th>
                                <th className="num">{t("count")}</th>
                                <th className="num">{t("duration")}</th>
                                <th></th>
                              </tr>
                            </thead>
                            <tbody>
                              {Object.entries(o.lastRun.stats.perSource).map(([id, s]) => (
                                <tr key={id}>
                                  <td>{id}</td>
                                  <td className="num">{s.count}</td>
                                  <td className="num">{fmtMs(s.ms)}</td>
                                  <td>{s.error && <span className="err-text">{s.error}</span>}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </>
                )}
              </Card>
            </>
          );
        }}
      </Async>

      <AiCard />

      <Card title={t("summary_title")}>
        <Async f={sum}>{(s) => <p className="prewrap">{s.text}</p>}</Async>
      </Card>
    </>
  );
}
