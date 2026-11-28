import type { ReactNode } from "react";
import { MOCK } from "./api";
import { useHashRoute } from "./hooks";
import { t, type Key } from "./i18n";
import { Applications } from "./pages/Applications";
import { Audit } from "./pages/Audit";
import { Cv } from "./pages/Cv";
import { Jobs } from "./pages/Jobs";
import { Outreach } from "./pages/Outreach";
import { Replies } from "./pages/Replies";
import { SettingsPage } from "./pages/Settings";
import { Today } from "./pages/Today";

const ROUTES: { id: string; label: Key; el: () => ReactNode }[] = [
  { id: "today", label: "nav_today", el: () => <Today /> },
  { id: "jobs", label: "nav_jobs", el: () => <Jobs /> },
  { id: "applications", label: "nav_applications", el: () => <Applications /> },
  { id: "outreach", label: "nav_outreach", el: () => <Outreach /> },
  { id: "replies", label: "nav_replies", el: () => <Replies /> },
  { id: "cv", label: "nav_cv", el: () => <Cv /> },
  { id: "settings", label: "nav_settings", el: () => <SettingsPage /> },
  { id: "audit", label: "nav_audit", el: () => <Audit /> },
];

export function App() {
  const route = useHashRoute();
  const cur = ROUTES.find((r) => r.id === route) ?? ROUTES[0]!;
  const q = MOCK ? "?mock=1" : "";
  return (
    <>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        {t("skip")}
      </a>
      <header className="topbar">
        <div className="brand">
          {t("appName")} <span className="muted">{t("appTagline")}</span>
        </div>
        <nav aria-label="Main">
          <ul>
            {ROUTES.map((r) => (
              <li key={r.id}>
                <a href={`${q}#/${r.id}`} aria-current={r.id === cur.id ? "page" : undefined}>
                  {t(r.label)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main id="main" tabIndex={-1}>
        {MOCK && <p className="alert alert-info">{t("mockBanner")}</p>}
        <div key={cur.id}>{cur.el()}</div>
      </main>
    </>
  );
}
