import type { OutreachRow, Paged } from "../../../src/server/api-types";
import { useGet } from "../hooks";
import { t } from "../i18n";
import { Async, Chip, Collapsible, Empty, ExtLink, PageHeader, StatusChip, fmtDate } from "../ui";

export function Outreach() {
  const f = useGet<Paged<OutreachRow>>("/outreach?limit=200");
  return (
    <>
      <PageHeader title={t("outreach_title")} />
      <Async f={f}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty />
          ) : (
            <div className="letters">
              {d.items.map((o) => (
                <article className="letter" key={o.id}>
                  <header className="letter-head">
                    <div>
                      <h3>{o.company}</h3>
                      <div className="letter-sub">
                        {t("to")}: <span className="addr">{o.toEmail}</span>
                      </div>
                    </div>
                    <div className="letter-tags">
                      <StatusChip status={o.status} tone={o.status === "sent" ? "good" : o.status === "dry_run" ? "info" : "neutral"} />
                      {o.dryRun && o.status !== "dry_run" && <Chip tone="info">{t("dryRunTag")}</Chip>}
                      {o.kind === "followup" ? <Chip tone="warn">{t("followup")}</Chip> : <Chip>{t("initial")}</Chip>}
                    </div>
                  </header>
                  <p className="subject-line">
                    <b>{t("subject")}</b>
                    {o.subject}
                  </p>
                  <div className="letter-meta">
                    <span className="break">
                      {t("foundAt")}: <ExtLink href={o.emailSourceUrl}>{o.emailSourceUrl}</ExtLink>
                    </span>
                    <span>{o.sentAt ? <>{t("sentAt")}: <b>{fmtDate(o.sentAt)}</b></> : <b>{fmtDate(o.createdAt)}</b>}</span>
                  </div>
                  <Collapsible label={t("body")}>
                    <p className="prewrap">{o.body}</p>
                  </Collapsible>
                </article>
              ))}
            </div>
          )
        }
      </Async>
    </>
  );
}
