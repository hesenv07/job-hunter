import type { OutreachRow, Paged } from "../../../src/server/api-types";
import { useGet } from "../hooks";
import { t } from "../i18n";
import { Async, Chip, Collapsible, Empty, ExtLink, PageHeader, fmtDate } from "../ui";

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
            d.items.map((o) => (
              <article className="card" key={o.id}>
                <header className="row wrap between">
                  <h3>{o.company}</h3>
                  <div className="row wrap">
                    <Chip tone={o.status === "sent" ? "good" : o.status === "dry_run" ? "info" : "neutral"}>{o.status}</Chip>
                    {o.dryRun && <Chip tone="info">{t("dryRunTag")}</Chip>}
                    {o.kind === "followup" ? <Chip tone="warn">{t("followup")}</Chip> : <Chip>{t("initial")}</Chip>}
                  </div>
                </header>
                <p className="muted">
                  {t("to")}: <strong>{o.toEmail}</strong> · {t("foundAt")}: <ExtLink href={o.emailSourceUrl}>{o.emailSourceUrl}</ExtLink> ·{" "}
                  {o.sentAt ? `${t("sentAt")}: ${fmtDate(o.sentAt)}` : fmtDate(o.createdAt)}
                </p>
                <p>
                  <strong>{t("subject")}:</strong> {o.subject}
                </p>
                <Collapsible label={t("body")}>
                  <p className="prewrap">{o.body}</p>
                </Collapsible>
              </article>
            ))
          )
        }
      </Async>
    </>
  );
}
