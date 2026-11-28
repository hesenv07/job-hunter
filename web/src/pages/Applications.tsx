import { useState } from "react";
import type { ApplicationRow, Paged } from "../../../src/server/api-types";
import { post, screenshotUrl } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Chip, Collapsible, Empty, ExtLink, Modal, PageHeader, ScoreBadge, fmtDate } from "../ui";

type Tab = "all" | "needs" | "submitted" | "replies";
const TABS: { id: Tab; label: Key; q: string }[] = [
  { id: "all", label: "tab_all", q: "" },
  { id: "needs", label: "tab_needs", q: "&status=needs_founder" },
  { id: "submitted", label: "tab_submitted", q: "&status=submitted" },
  { id: "replies", label: "tab_replies", q: "" },
];
const OUTCOME = new Set(["replied", "interview", "rejected", "offer"]);

function tone(s: string): "good" | "warn" | "bad" | "info" | "neutral" {
  if (s === "interview" || s === "offer" || s === "submitted") return "good";
  if (s === "needs_founder") return "warn";
  if (s === "rejected" || s === "failed") return "bad";
  if (s === "dry_run" || s === "replied") return "info";
  return "neutral";
}

function AppCard({ a, onChanged }: { a: ApplicationRow; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);

  async function mark(status: string) {
    setBusy(true);
    setErr(null);
    try {
      await post(`/applications/${a.id}/mark`, { status });
      onChanged();
    } catch (e) {
      setErr(`${t("mark_failed")}: ${e instanceof Error ? e.message : ""}`);
    } finally {
      setBusy(false);
    }
  }

  const needs = a.status === "needs_founder";
  return (
    <article className={`card app ${needs ? "app-needs" : ""}`}>
      <header className="row wrap between">
        <div>
          <h3>{a.title}</h3>
          <div className="muted">
            {a.company} · {a.location}
          </div>
        </div>
        <div className="row wrap">
          <ScoreBadge score={a.score} />
          <Chip tone={tone(a.status)}>{a.status}</Chip>
          {a.dryRun && <Chip tone="info">{t("dryRunTag")}</Chip>}
          {a.outcome && <Chip tone={tone(a.outcome)}>{t("outcome")}: {a.outcome}</Chip>}
        </div>
      </header>
      <p className="muted">
        {t("method")}: {a.method === "ats" ? t("method_ats") : t("method_email")} · {t("createdAt")}: {fmtDate(a.createdAt)}
        {a.submittedAt && ` · ${t("submittedAt")}: ${fmtDate(a.submittedAt)}`} · <ExtLink href={a.url}>{t("posting")}</ExtLink>
      </p>
      {needs && (
        <div className="needs-box">
          {a.needsReason && (
            <p>
              <strong>{t("needsReason")}:</strong> {a.needsReason}
            </p>
          )}
          <div className="row wrap">
            <ExtLink href={a.applyUrl ?? a.url} className="btn btn-primary btn-big">
              {t("openForm")} ↗
            </ExtLink>
            <button type="button" className="btn" disabled={busy} onClick={() => void mark("submitted")}>
              {t("markSubmitted")}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void mark("skipped")}>
              {t("markSkipped")}
            </button>
          </div>
        </div>
      )}
      {a.status === "submitted" && (
        <div className="row wrap">
          <button type="button" className="btn" disabled={busy} onClick={() => void mark("interview")}>{t("markInterview")}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void mark("rejected")}>{t("markRejected")}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void mark("offer")}>{t("markOffer")}</button>
        </div>
      )}
      {err && <p className="alert alert-err" role="alert">{err}</p>}
      {a.coverLetter && (
        <Collapsible label={t("coverLetter")}>
          <p className="prewrap">{a.coverLetter}</p>
        </Collapsible>
      )}
      {a.screenshots.length > 0 && (
        <div>
          <div className="muted">{t("screenshots")}</div>
          <div className="thumbs">
            {a.screenshots.map((n) => (
              <button type="button" key={n} className="thumb" onClick={() => setZoom(n)} aria-label={`${t("enlarge")}: ${n}`}>
                <img src={screenshotUrl(n)} alt={n} loading="lazy" width={160} height={100} />
              </button>
            ))}
          </div>
        </div>
      )}
      {zoom && (
        <Modal label={zoom} onClose={() => setZoom(null)}>
          <img className="zoom" src={screenshotUrl(zoom)} alt={zoom} />
        </Modal>
      )}
    </article>
  );
}

export function Applications() {
  const [tab, setTab] = useState<Tab>("needs");
  const q = TABS.find((x) => x.id === tab)!.q;
  const f = useGet<Paged<ApplicationRow>>(`/applications?limit=200${q}`);

  return (
    <>
      <PageHeader title={t("apps_title")} />
      <div className="tabs" role="tablist">
        {TABS.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={`tab ${tab === x.id ? "on" : ""}`} onClick={() => setTab(x.id)}>
            {t(x.label)}
          </button>
        ))}
      </div>
      <Async f={f}>
        {(d) => {
          const items = tab === "replies" ? d.items.filter((a) => OUTCOME.has(a.status) || a.outcome) : d.items;
          return items.length === 0 ? (
            <Empty />
          ) : (
            <>
              {items.map((a) => (
                <AppCard key={a.id} a={a} onChanged={f.reload} />
              ))}
            </>
          );
        }}
      </Async>
    </>
  );
}
