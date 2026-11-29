import type { ReactNode } from "react";
import type { Overview } from "../../src/server/api-types";
import { MOCK } from "./api";
import { useGet, useHashRoute } from "./hooks";
import { t, type Key } from "./i18n";
import { Applications } from "./pages/Applications";
import { Audit } from "./pages/Audit";
import { Cv } from "./pages/Cv";
import { Jobs } from "./pages/Jobs";
import { Outreach } from "./pages/Outreach";
import { Replies } from "./pages/Replies";
import { SettingsPage } from "./pages/Settings";
import { Today, agentState } from "./pages/Today";
import { fmtDate } from "./ui";

type Group = "top" | "out" | "in" | "desk";
const ROUTES: { id: string; label: Key; el: () => ReactNode; group: Group }[] = [
  { id: "today", label: "nav_today", el: () => <Today />, group: "top" },
  { id: "jobs", label: "nav_jobs", el: () => <Jobs />, group: "out" },
  { id: "applications", label: "nav_applications", el: () => <Applications />, group: "out" },
  { id: "outreach", label: "nav_outreach", el: () => <Outreach />, group: "out" },
  { id: "replies", label: "nav_replies", el: () => <Replies />, group: "in" },
  { id: "cv", label: "nav_cv", el: () => <Cv />, group: "desk" },
  { id: "settings", label: "nav_settings", el: () => <SettingsPage />, group: "desk" },
  { id: "audit", label: "nav_audit", el: () => <Audit />, group: "desk" },
];
const GROUPS: { id: Group; label?: Key }[] = [{ id: "top" }, { id: "out", label: "nav_group_out" }, { id: "in", label: "nav_group_in" }, { id: "desk", label: "nav_group_desk" }];

/** Small airmail envelope: the product's mark. */
function Mark() {
  return (
    <svg className="mark" viewBox="0 0 28 20" aria-hidden="true" focusable="false">
      <rect className="mark-edge" x="1" y="1" width="26" height="18" rx="2.5" />
      <rect className="mark-paper" x="4" y="4" width="20" height="12" rx="1" />
      <path className="mark-flap" d="M4.5 4.8L14 11l9.5-6.2" />
    </svg>
  );
}

function badgeFor(id: string, o: Overview | null): { n: number; tone: "warn" | "info"; label: Key } | null {
  if (!o) return null;
  if (id === "applications" && o.today.needsFounder > 0) return { n: o.today.needsFounder, tone: "warn", label: "needs_badge" };
  if (id === "replies" && o.today.replies > 0) return { n: o.today.replies, tone: "info", label: "replies_badge" };
  return null;
}

export function App() {
  const route = useHashRoute();
  const cur = ROUTES.find((r) => r.id === route) ?? ROUTES[0]!;
  const q = MOCK ? "?mock=1" : "";
  const ov = useGet<Overview>("/overview", 30000);
  const o = ov.data;
  const st = o ? agentState(o) : null;

  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        {t("skip")}
      </a>
      <aside className="rail">
        <a className="brand" href={`${q}#/today`}>
          <Mark />
          <span className="brand-text">
            <span className="brand-name">{t("appName")}</span>
            <span className="brand-tag">{t("appTagline")}</span>
          </span>
        </a>
        {st && (
          <div className={`rail-state tone-${st.tone}`} role="status">
            <span className="led" aria-hidden="true" />
            <span className="rail-state-l">{t(st.short)}</span>
            <span className="rail-state-next">
              {t("nextRun")}: {o!.nextRunAt ? fmtDate(o!.nextRunAt) : t("nextRunNone")}
            </span>
          </div>
        )}
        <nav aria-label={t("nav_label")} className="nav">
          {GROUPS.map((g) => (
            <div className="nav-group" key={g.id}>
              {g.label && <div className="nav-group-l" aria-hidden="true">{t(g.label)}</div>}
              <ul>
                {ROUTES.filter((r) => r.group === g.id).map((r) => {
                  const b = badgeFor(r.id, o);
                  return (
                    <li key={r.id}>
                      <a href={`${q}#/${r.id}`} aria-current={r.id === cur.id ? "page" : undefined}>
                        <span>{t(r.label)}</span>
                        {b && (
                          <span className={`nav-badge nav-badge-${b.tone}`}>
                            {b.n}
                            <span className="sr-only"> {t(b.label)}</span>
                          </span>
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        {MOCK && (
          <p className="mock-flag" title={t("mockBanner")}>
            {t("mock_short")}
          </p>
        )}
      </aside>
      <main id="main" tabIndex={-1}>
        {MOCK && <p className="sr-only">{t("mockBanner")}</p>}
        <div key={cur.id} className="page">{cur.el()}</div>
      </main>
    </div>
  );
}
