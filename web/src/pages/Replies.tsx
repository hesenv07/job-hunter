import type { Paged, ReplyRow } from "../../../src/server/api-types";
import { MOCK } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Chip, Empty, PageHeader, fmtDate } from "../ui";

const TONE: Record<string, "good" | "bad" | "info" | "warn" | "neutral"> = {
  interview: "good",
  rejection: "bad",
  auto_ack: "neutral",
  question: "warn",
  other: "neutral",
  bounce: "bad",
};
const q = MOCK ? "?mock=1" : "";

export function Replies() {
  const f = useGet<Paged<ReplyRow>>("/replies?limit=200");
  return (
    <>
      <PageHeader title={t("replies_title")} />
      <Async f={f}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty />
          ) : (
            <div className="letters">
              {d.items.map((r) => {
                const c = r.classification ?? "unknown";
                return (
                  <article className="letter" key={r.id}>
                    <header className="letter-head">
                      <div>
                        <h3>{r.subject}</h3>
                        <div className="letter-sub">
                          {r.company && <strong>{r.company} </strong>}
                          <span className="muted">
                            {t("from")}: {r.fromAddr}
                          </span>
                        </div>
                      </div>
                      <div className="letter-tags">
                        <Chip tone={TONE[c] ?? "neutral"}>{t(`cls_${c}` as Key) ?? c}</Chip>
                      </div>
                    </header>
                    {r.summary && <p style={{ marginTop: 10 }}>{r.summary}</p>}
                    <div className="letter-meta">
                      <span>
                        {t("received")}: <b>{fmtDate(r.receivedAt)}</b>
                      </span>
                      {r.applicationId !== null && <a href={`${q}#/applications`}>{t("application")} #{r.applicationId}</a>}
                      {r.outreachId !== null && <a href={`${q}#/outreach`}>{t("outreachLink")}{r.outreachId}</a>}
                    </div>
                  </article>
                );
              })}
            </div>
          )
        }
      </Async>
    </>
  );
}
