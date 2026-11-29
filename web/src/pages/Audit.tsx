import type { AuditRow } from "../../../src/server/api-types";
import { useGet } from "../hooks";
import { t } from "../i18n";
import { Async, Chip, Empty, PageHeader, fmtDate } from "../ui";

export function Audit() {
  const f = useGet<AuditRow[]>("/audit?limit=200");
  return (
    <>
      <PageHeader title={t("audit_title")} />
      <Async f={f}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty />
          ) : (
            <div className="table-wrap">
              <table className="audit stack">
                <thead>
                  <tr>
                    <th>{t("col_time")}</th>
                    <th>{t("col_action")}</th>
                    <th>{t("col_target")}</th>
                    <th>{t("col_detail")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td data-label={t("col_time")} className="nowrap">{fmtDate(r.ts)}</td>
                      <td data-label={t("col_action")}>
                        <span className="act">{r.action}</span> {r.dryRun && <Chip tone="info">{t("dryRunTag")}</Chip>}
                      </td>
                      <td data-label={t("col_target")} className="break">{r.target ?? "—"}</td>
                      <td data-label={t("col_detail")}>
                        <code className="break">{Object.keys(r.detail).length ? JSON.stringify(r.detail) : ""}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
    </>
  );
}
