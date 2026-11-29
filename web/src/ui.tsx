import { useEffect, useRef, useState, type ReactNode } from "react";
import { statusLabel, t } from "./i18n";
import type { Fetched } from "./hooks";

/** Only http(s) URLs are ever used as links. */
export function safeUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:" ? p.href : null;
  } catch {
    return null;
  }
}

/* One drawn icon family: 16px grid, 1.5 stroke, round caps. */
const PATHS = {
  chevron: "M6 4l4 4-4 4",
  external: "M6.5 3.5H3.5v9h9v-3M9 3.5h3.5V7M12.5 3.5L7 9",
  check: "M3.5 8.5l3 3 6-7",
  alert: "M8 5.5v3M8 11h.01M7.1 2.6L1.9 11.8A1 1 0 002.8 13.3h10.4a1 1 0 00.9-1.5L8.9 2.6a1 1 0 00-1.8 0z",
  play: "M5 3.5v9l7-4.5z",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  power: "M8 2v5.5M4.6 4.3a5 5 0 106.8 0",
  arrow: "M3 8h10M9 4l4 4-4 4",
  minus: "M4 8h8",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ""}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function ExtLink({ href, children, className }: { href: string | null | undefined; children: ReactNode; className?: string }) {
  const u = safeUrl(href);
  if (!u) return <span className="muted">—</span>;
  return (
    <a href={u} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}

export function fmtDate(s: string | null | undefined): string {
  if (!s) return "—";
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleString("az", { dateStyle: "short", timeStyle: "short" });
}

const AZ_MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"];
const AZ_DAYS = ["Bazar", "Bazar ertəsi", "Çərşənbə axşamı", "Çərşənbə", "Cümə axşamı", "Cümə", "Şənbə"];
/** "Şənbə, 29 noyabr": written out so it never depends on the browser's locale data. */
export function fmtDay(d: Date): string {
  return `${AZ_DAYS[d.getDay()]}, ${d.getDate()} ${AZ_MONTHS[d.getMonth()]}`;
}
const pad = (n: number) => String(n).padStart(2, "0");

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

export function PageHeader({ title, children, lead }: { title: string; children?: ReactNode; lead?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{title}</h1>
        {lead && <p className="page-lead">{lead}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function Card({ title, children, className, aside }: { title?: string; children: ReactNode; className?: string; aside?: ReactNode }) {
  return (
    <section className={`panel ${className ?? ""}`}>
      {(title || aside) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export function Loading() {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">{t("loading")}</span>
      <i style={{ width: "42%" }} />
      <i style={{ width: "88%" }} />
      <i style={{ width: "64%" }} />
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: { message: string; status: number }; onRetry?: () => void }) {
  const down = error.status === 0 || error.status >= 502;
  return (
    <div className="alert alert-err" role="alert">
      <Icon name="alert" />
      <div className="alert-body">
        {down ? (
          <p>
            {t("error_down")} <code>{t("error_down_cmd")}</code>
          </p>
        ) : (
          <p>
            {t("error_generic")}: {error.message}
          </p>
        )}
        {onRetry && (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            {t("retry")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Renders loading / error / data for a useGet result. */
export function Async<T>({ f, children }: { f: Fetched<T>; children: (d: T) => ReactNode }) {
  if (f.data === null) {
    if (f.error) return <ErrorBox error={f.error} onRetry={f.reload} />;
    return <Loading />;
  }
  return (
    <>
      {f.error && <ErrorBox error={f.error} onRetry={f.reload} />}
      {children(f.data)}
    </>
  );
}

export function Empty({ filtered }: { filtered?: boolean }) {
  return <p className="empty">{filtered ? t("emptyFiltered") : t("empty")}</p>;
}

export type Tone = "neutral" | "good" | "warn" | "bad" | "info";

export function Chip({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

/** A raw status code shown as its Azerbaijani label; the code stays as a tooltip. */
export function StatusChip({ status, tone = "neutral", prefix }: { status: string; tone?: Tone; prefix?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={status}>
      {prefix && `${prefix}: `}
      {statusLabel(status)}
    </span>
  );
}

export function ScoreBadge({ score, threshold = 70 }: { score: number | null; threshold?: number }) {
  if (score === null) return <span className="muted">—</span>;
  const tone = score >= threshold ? "good" : score >= threshold - 15 ? "warn" : "bad";
  return (
    <span className={`score score-${tone}`}>
      <span className="score-n">{Math.round(score)}</span>
      <span className="score-track" aria-hidden="true">
        <span style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
      </span>
    </span>
  );
}

export function Collapsible({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="collapsible">
      <button type="button" className="linkbtn disclose" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} className="disclose-icon" />
        {label}
      </button>
      {open && <div className="collapsible-body">{children}</div>}
    </div>
  );
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (o: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const cur = Math.floor(offset / limit) + 1;
  return (
    <nav className="pager" aria-label={t("page")}>
      <button type="button" className="btn btn-sm" disabled={cur <= 1} onClick={() => onChange(Math.max(0, offset - limit))}>
        {t("prev")}
      </button>
      <span className="pager-n">
        {t("page")} {cur} {t("of")} {pages} <span className="muted">({total} {t("total")})</span>
      </span>
      <button type="button" className="btn btn-sm" disabled={cur >= pages} onClick={() => onChange(offset + limit)}>
        {t("next")}
      </button>
    </nav>
  );
}

export function Modal({ onClose, label, children }: { onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        {children}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {t("close")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Bar({ value, max = 100, tone = "info", label }: { value: number; max?: number; tone?: "info" | "good" | "warn" | "bad"; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="bar" role="img" aria-label={label}>
      <div className={`bar-fill bar-${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Postmark: the dated cancellation stamp a run leaves on the day. */
export function Postmark({ date, label }: { date: string | null | undefined; label: string }) {
  const d = date ? new Date(date) : null;
  const ok = !!d && !isNaN(d.getTime());
  const day = ok ? `${pad(d!.getDate())}.${pad(d!.getMonth() + 1)}` : "—";
  const time = ok ? `${pad(d!.getHours())}:${pad(d!.getMinutes())}` : "";
  return (
    <svg className="postmark" viewBox="0 0 120 120" role="img" aria-label={`${label}: ${ok ? fmtDate(date) : "—"}`}>
      <circle cx="60" cy="60" r="55" />
      <circle cx="60" cy="60" r="45" />
      <path id="pm-arc" d="M 24 62 A 36 36 0 0 1 96 62" fill="none" stroke="none" />
      <text className="postmark-arc">
        <textPath href="#pm-arc" startOffset="50%" textAnchor="middle">
          {label}
        </textPath>
      </text>
      <line x1="30" y1="70" x2="90" y2="70" />
      <text x="60" y="86" textAnchor="middle" className="postmark-day">
        {day}
      </text>
      <text x="60" y="100" textAnchor="middle" className="postmark-time">
        {time}
      </text>
    </svg>
  );
}
