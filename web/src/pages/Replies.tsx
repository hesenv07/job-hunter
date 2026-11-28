import type { Paged, ReplyRow } from "../../../src/server/api-types";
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
            d.items.map((r) => {
              const c = r.classification ?? "unknown";
              return (
                <article className="card" key={r.id}>
                  <header className="row wrap between">
                    <h3>{r.subject}</h3>
                    <Chip tone={TONE[c] ?? "neutral"}>{t(`cls_${c}` as Key) ?? c}</Chip>
                  </header>
                  <p className="muted">
                    {t("from")}: {r.fromAddr} · {t("received")}: {fmtDate(r.receivedAt)}
                    {r.company && ` · ${r.company}`}
                  </p>
                  {r.summary && <p>{r.summary}</p>}
                  <p className="muted">
                    {r.applicationId !== null && <a href="#/applications">{t("application")} #{r.applicationId}</a>}
                    {r.outreachId !== null && <a href="#/outreach">{t("outreachLink")}{r.outreachId}</a>}
                  </p>
                </article>
              );
            })
          )
        }
      </Async>
    </>
  );
}
