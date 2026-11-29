import { useState } from "react";
import type { CvView, FeedbackBucket } from "../../../src/server/api-types";
import { post } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Bar, Card, Chip, Icon, PageHeader, fmtDate } from "../ui";

const SEV = ["high", "medium", "low"] as const;
const SEV_TONE = { high: "bad", medium: "warn", low: "neutral" } as const;

function Buckets({ title, rows }: { title: string; rows: FeedbackBucket[] }) {
  const max = Math.max(0.01, ...rows.map((r) => r.rate));
  return (
    <div className="fb">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">{t("noData")}</p>
      ) : (
        <ul className="bars">
          {rows.map((r) => (
            <li key={r.key}>
              <div className="bars-l">
                <span className="break">
                  <strong>{(r.rate * 100).toFixed(1)}%</strong> {r.key}
                </span>
                <span className="muted">
                  {r.sent} {t("fb_sent")}, {r.replies} {t("fb_replies")}, {r.interviews} {t("fb_interviews")}
                </span>
              </div>
              <Bar value={r.rate} max={max} label={`${r.key}: ${(r.rate * 100).toFixed(1)}%`} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Cv() {
  const f = useGet<CvView>("/cv");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function analyze() {
    setBusy(true);
    setMsg(null);
    try {
      await post("/cv/analyze");
      setMsg(t("cv_analyzing"));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={t("cv_title")} lead={t("cv_never_edit")}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void analyze()}>
          {t("cv_analyze")}
        </button>
      </PageHeader>
      {msg && <p className="alert alert-info" role="status">{msg}</p>}
      <Async f={f}>
        {(d) => {
          const r = d.report;
          const tone = (n: number) => (n >= 75 ? "good" : n >= 50 ? "warn" : "bad");
          return (
            <>
              <div className="cv-layout">
                <div>
                  <Card title={t("cv_health")}>
                    {!r ? (
                      <p className="empty">{t("cv_noReport")}</p>
                    ) : (
                      <div className="health">
                        <div className={`health-n score-${tone(r.score)}`}>
                          {r.score}
                          <span className="health-of">/ 100</span>
                        </div>
                        <div className="grow">
                          <Bar value={r.score} tone={tone(r.score)} label={`${t("cv_health")}: ${r.score}/100`} />
                          <div className="muted" style={{ marginTop: 6 }}>{fmtDate(r.generatedAt)}</div>
                        </div>
                      </div>
                    )}
                  </Card>

                  {r && (
                    <Card title={t("cv_issues")}>
                      {r.issues.length === 0 ? (
                        <p className="empty">{t("cv_noIssues")}</p>
                      ) : (
                        SEV.map((sev) => {
                          const list = r.issues.filter((i) => i.severity === sev);
                          if (!list.length) return null;
                          return (
                            <div key={sev}>
                              <h3 className="sev-head">
                                <Chip tone={SEV_TONE[sev]}>{t(`sev_${sev}` as Key)}</Chip> {list.length}
                              </h3>
                              <ul className="issues">
                                {list.map((i, n) => (
                                  <li key={n}>
                                    <div>
                                      <span className="issue-msg">{i.message}</span>
                                      <span className="issue-cat">{i.category}</span>
                                    </div>
                                    {i.evidence && (
                                      <div className="issue-ev">
                                        {t("evidence")}: “{i.evidence}”
                                      </div>
                                    )}
                                    <div className="issue-fix">
                                      <b>{t("suggestion")}:</b> {i.suggestion}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          );
                        })
                      )}
                    </Card>
                  )}
                </div>

                <div>
                  {r && (
                    <Card title={t("cv_missing")}>
                      {r.missingKeywords.length === 0 ? (
                        <p className="empty">{t("noData")}</p>
                      ) : (
                        <ul className="bars">
                          {r.missingKeywords.map((k) => (
                            <li key={k.keyword}>
                              <div className="bars-l">
                                <strong>{k.keyword}</strong>
                                <span className="muted">
                                  {Math.round(k.demandPct)}% {t("demand")}
                                </span>
                              </div>
                              <Bar value={k.demandPct} tone="warn" label={`${k.keyword}: ${Math.round(k.demandPct)}%`} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </Card>
                  )}

                  {r && r.feedbackInsights.length > 0 && (
                    <Card title={t("cv_insights")}>
                      <ul className="insights">
                        {r.feedbackInsights.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </Card>
                  )}

                  <Card title={t("cv_profile")}>
                    {!d.profile ? (
                      <p className="empty">{t("noData")}</p>
                    ) : (
                      <>
                        <p className="profile-name">{d.profile.fullName}</p>
                        <p className="profile-head">{d.profile.headline}</p>
                        <dl className="facts">
                          <div><dt>{t("p_seniority")}</dt><dd>{d.profile.seniority}</dd></div>
                          <div><dt>{t("p_years")}</dt><dd>{d.profile.yearsExperience}</dd></div>
                          <div><dt>{t("p_location")}</dt><dd>{d.profile.location}</dd></div>
                          <div><dt>{t("p_relocation")}</dt><dd>{d.profile.openToRelocation ? t("yes") : t("no")}</dd></div>
                          <div><dt>{t("p_remote")}</dt><dd>{d.profile.openToRemote ? t("yes") : t("no")}</dd></div>
                        </dl>
                        <h3>{t("p_target")}</h3>
                        <div className="chips">{d.profile.targetRoles.map((x) => <Chip key={x} tone="info">{x}</Chip>)}</div>
                        <h3>{t("p_titles")}</h3>
                        <div className="chips">{d.profile.titles.map((x) => <Chip key={x}>{x}</Chip>)}</div>
                        <h3>{t("p_skills")}</h3>
                        <div className="chips">
                          {d.profile.skills.map((x) => (
                            <Chip key={x} tone={d.profile!.primarySkills.includes(x) ? "good" : "neutral"}>{x}</Chip>
                          ))}
                        </div>
                      </>
                    )}
                  </Card>

                  <Card title={t("cv_versions")}>
                    {d.versions.length === 0 ? (
                      <p className="empty">{t("noData")}</p>
                    ) : (
                      <ul className="versions">
                        {d.versions.map((v) => (
                          <li key={v.id}>
                            <span className="muted">#{v.id}</span>
                            <strong className="break">{v.filename}</strong>
                            <span className="muted">{fmtDate(v.createdAt)}</span>
                            {v.active && (
                              <Chip tone="good">
                                <Icon name="check" size={12} /> {t("active")}
                              </Chip>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </div>
              </div>

              <Card title={t("cv_feedback")}>
                <div className="grid2">
                  <Buckets title={t("fb_version")} rows={d.feedback.byCvVersion} />
                  <Buckets title={t("fb_role")} rows={d.feedback.byRole} />
                  <Buckets title={t("fb_source")} rows={d.feedback.bySource} />
                  <Buckets title={t("fb_country")} rows={d.feedback.byCountry} />
                  <Buckets title={t("fb_keyword")} rows={d.feedback.byKeyword} />
                </div>
              </Card>
            </>
          );
        }}
      </Async>
    </>
  );
}
