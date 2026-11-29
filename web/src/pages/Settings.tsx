import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ManualLink, Settings } from "../../../src/server/api-types";
import { post, put } from "../api";
import { useGet } from "../hooks";
import { t, type Key } from "../i18n";
import { Async, Card, ExtLink, PageHeader, fmtDate } from "./../ui";
import { SOURCES } from "./Jobs";

function TagInput({ label, help, value, onChange }: { label: string; help?: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState("");
  const id = `tag-${label}`;
  const add = () => {
    const v = text.trim();
    if (v && !value.includes(v)) onChange([...value, v]);
    setText("");
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="tags">
        {value.map((v) => (
          <span className="tag" key={v}>
            {v}
            <button type="button" aria-label={`${t("tag_remove")}: ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>
              ×
            </button>
          </span>
        ))}
        <input id={id} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={add} placeholder={t("tag_add")} />
      </div>
      {help && <div className="help">{help}</div>}
    </div>
  );
}

function Toggle({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="field">
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
      </label>
      {help && <div className="help">{help}</div>}
    </div>
  );
}

function Num({ label, help, value, onChange, min = 0, max }: { label: string; help?: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const id = `n-${label}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="number" inputMode="numeric" min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} />
      {help && <div className="help">{help}</div>}
    </div>
  );
}

const CAPS = ["applicationsPerDay", "emailsPerDay", "emailSpacingSeconds", "warmupStart", "warmupStep", "followUpAfterDays", "llmScoringPerRun", "sameCompanyCooldownDays"] as const;

function Sec({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-sec">
      <h2>{title}</h2>
      <div className="settings-body">{children}</div>
    </section>
  );
}

function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState<Settings>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setS(initial), [initial]);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setOk(false);
    setS((p) => ({ ...p, [k]: v }));
  };

  async function save() {
    setBusy(true);
    setErr(null);
    setOk(false);
    try {
      // server-owned read-only fields are not sent
      const { gmailAddress: _g, dashboardPort: _p, ...body } = s;
      void _g;
      void _p;
      const saved = await put<Settings>("/settings", body);
      setS(saved);
      setOk(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const time = `${String(s.scheduleHour).padStart(2, "0")}:${String(s.scheduleMinute).padStart(2, "0")}`;

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="panel settings-panel">
      <Sec title={t("s_basic")}>
        <Toggle label={t("s_dryRun")} help={t("s_dryRun_help")} checked={s.dryRun} onChange={(v) => set("dryRun", v)} />
        <Toggle label={t("s_paused")} checked={s.paused} onChange={(v) => set("paused", v)} />
      </Sec>

      <Sec title={t("s_search")}>
        <TagInput label={t("s_targetRoles")} help={t("s_targetRoles_help")} value={s.targetRoles} onChange={(v) => set("targetRoles", v)} />
        <TagInput label={t("s_extraKeywords")} value={s.extraKeywords} onChange={(v) => set("extraKeywords", v)} />
        <TagInput label={t("s_countriesInclude")} help={t("s_countriesInclude_help")} value={s.countriesInclude} onChange={(v) => set("countriesInclude", v)} />
        <TagInput label={t("s_countriesExclude")} value={s.countriesExclude} onChange={(v) => set("countriesExclude", v)} />
        <Toggle label={t("s_remote")} checked={s.remote} onChange={(v) => set("remote", v)} />
        <Toggle label={t("s_relocation")} checked={s.relocation} onChange={(v) => set("relocation", v)} />
        <Num label={t("s_scoreThreshold")} help={t("s_scoreThreshold_help")} value={s.scoreThreshold} max={100} onChange={(v) => set("scoreThreshold", v)} />
        <TagInput label={t("s_excludeTitleKeywords")} help={t("s_excludeTitleKeywords_help")} value={s.excludeTitleKeywords ?? []} onChange={(v) => set("excludeTitleKeywords", v)} />
        <label className="check"><input type="checkbox" checked={s.excludePartTime} onChange={(e) => set("excludePartTime", e.target.checked)} /> {t("s_excludePartTime")}</label>
        <Num label={t("s_minMonthlyUsd")} help={t("s_minMonthlyUsd_help")} value={s.minMonthlyUsd} max={100000} onChange={(v) => set("minMonthlyUsd", v)} />
      </Sec>

      <Sec title={t("s_ai")}>
        <div className="grid2">
          <div className="field">
            <label htmlFor="m-fast">{t("s_models_fast")}</label>
            <input id="m-fast" value={s.models.fast} onChange={(e) => set("models", { ...s.models, fast: e.target.value })} />
            <div className="help">{t("s_models_help")}</div>
          </div>
          <div className="field">
            <label htmlFor="m-smart">{t("s_models_smart")}</label>
            <input id="m-smart" value={s.models.smart} onChange={(e) => set("models", { ...s.models, smart: e.target.value })} />
            <div className="help">{t("s_models_help")}</div>
          </div>
          <Num label={t("s_llmDailyTokenBudget")} help={t("s_llmDailyTokenBudget_help")} value={s.llmDailyTokenBudget} max={100000000} onChange={(v) => set("llmDailyTokenBudget", v)} />
          <Num label={t("s_llmJobsPerDay")} help={t("s_llmJobsPerDay_help")} value={s.llmJobsPerDay} max={1000} onChange={(v) => set("llmJobsPerDay", v)} />
          <Num label={t("s_cvReviewEveryDays")} help={t("s_cvReviewEveryDays_help")} value={s.cvReviewEveryDays} min={1} max={365} onChange={(v) => set("cvReviewEveryDays", v)} />
        </div>
      </Sec>

      <Sec title={t("s_caps")}>
        <div className="grid2">
          {CAPS.map((c) => (
            <Num key={c} label={t(`cap_${c}` as Key)} help={t(`cap_${c}_help` as Key)} value={s.caps[c]} onChange={(v) => set("caps", { ...s.caps, [c]: v })} />
          ))}
        </div>
      </Sec>

      <Sec title={t("s_blacklist")}>
        <TagInput label={t("bl_companies")} value={s.blacklist.companies} onChange={(v) => set("blacklist", { ...s.blacklist, companies: v })} />
        <TagInput label={t("bl_keywords")} value={s.blacklist.keywords} onChange={(v) => set("blacklist", { ...s.blacklist, keywords: v })} />
        <TagInput label={t("bl_countries")} value={s.blacklist.countries} onChange={(v) => set("blacklist", { ...s.blacklist, countries: v })} />
      </Sec>

      <Sec title={t("s_sources")}>
        <div className="grid3">
          {SOURCES.map((id) => (
            <label className="check" key={id}>
              <input type="checkbox" checked={s.sources[id as keyof Settings["sources"]] !== false} onChange={(e) => set("sources", { ...s.sources, [id]: e.target.checked })} /> {id}
            </label>
          ))}
        </div>
      </Sec>

      <Sec title={t("s_automation")}>
        <Toggle label={t("s_outreach")} checked={s.outreachEnabled} onChange={(v) => set("outreachEnabled", v)} />
        <Toggle label={t("s_autoApply")} checked={s.autoApplyEnabled} onChange={(v) => set("autoApplyEnabled", v)} />
      </Sec>

      <Sec title={t("s_integrations")}>
        <div className="field">
          <label htmlFor="gmail">{t("s_gmail")}</label>
          <input id="gmail" value={s.gmailAddress} readOnly />
          <div className="help">{t("s_gmail_help")}</div>
        </div>
        <Toggle label={t("s_telegram")} checked={s.telegramEnabled} onChange={(v) => set("telegramEnabled", v)} />
        <div className="field">
          <label htmlFor="browser">{t("s_browser")}</label>
          <select id="browser" value={s.browserChannel} onChange={(e) => set("browserChannel", e.target.value as Settings["browserChannel"])}>
            <option value="chrome">chrome</option>
            <option value="chromium">chromium</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="sched">{t("s_schedule")}</label>
          <input
            id="sched"
            type="time"
            value={time}
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (Number.isFinite(h) && Number.isFinite(m)) setS((p) => ({ ...p, scheduleHour: h, scheduleMinute: m }));
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="port">{t("s_port")}</label>
          <input id="port" value={s.dashboardPort} readOnly />
          <div className="help">{t("s_port_help")}</div>
        </div>
      </Sec>

      </div>

      <div className="savebar">
        {err && <span className="alert alert-err" role="alert">{t("settings_failed")}: {err}</span>}
        {ok && <span className="alert alert-ok" role="status">{t("settings_saved")}</span>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? t("saving") : t("save")}
        </button>
      </div>
    </form>
  );
}

function ManualLinks() {
  const f = useGet<ManualLink[]>("/manual-links");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function add() {
    setErr(null);
    try {
      await post("/manual-links", { url: url.trim(), note: note.trim() || null });
      setUrl("");
      setNote("");
      f.reload();
    } catch (e) {
      setErr(`${t("manual_failed")}: ${e instanceof Error ? e.message : ""}`);
    }
  }

  return (
    <Card title={t("manual_title")}>
      <p className="muted" style={{ maxWidth: "75ch", marginTop: -6 }}>{t("manual_note")}</p>
      <form className="row wrap end-align" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="field grow">
          <label htmlFor="ml-url">{t("manual_url")}</label>
          <input id="ml-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="field grow">
          <label htmlFor="ml-note">{t("manual_noteField")}</label>
          <input id="ml-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary">{t("manual_add")}</button>
      </form>
      {err && <p className="alert alert-err" role="alert">{err}</p>}
      <Async f={f}>
        {(l) =>
          l.length === 0 ? (
            <p className="empty">{t("manual_empty")}</p>
          ) : (
            <ul className="versions">
              {l.map((m) => (
                <li key={m.id}>
                  <ExtLink href={m.url}>{m.url}</ExtLink> {m.note && <span className="muted">({m.note})</span>} <span className="muted">{fmtDate(m.createdAt)}</span>
                </li>
              ))}
            </ul>
          )
        }
      </Async>
    </Card>
  );
}

export function SettingsPage() {
  const f = useGet<Settings>("/settings");
  return (
    <>
      <PageHeader title={t("settings_title")} />
      <Async f={f}>{(s) => <SettingsForm initial={s} />}</Async>
      <ManualLinks />
    </>
  );
}
