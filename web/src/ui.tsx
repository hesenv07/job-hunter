import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "./i18n";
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

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      <div className="row">{children}</div>
    </div>
  );
}

export function Card({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Loading() {
  return (
    <p className="muted" role="status">
      {t("loading")}
    </p>
  );
}

export function ErrorBox({ error, onRetry }: { error: { message: string; status: number }; onRetry?: () => void }) {
  const down = error.status === 0 || error.status >= 502;
  return (
    <div className="alert alert-err" role="alert">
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
        <button type="button" className="btn" onClick={onRetry}>
          {t("retry")}
        </button>
      )}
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

export function Chip({ tone = "neutral", children }: { tone?: "neutral" | "good" | "warn" | "bad" | "info"; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function ScoreBadge({ score, threshold = 70 }: { score: number | null; threshold?: number }) {
  if (score === null) return <span className="muted">—</span>;
  const tone = score >= threshold ? "good" : score >= threshold - 15 ? "warn" : "bad";
  return <span className={`score score-${tone}`}>{Math.round(score)}</span>;
}

export function Collapsible({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="collapsible">
      <button type="button" className="linkbtn" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} {label}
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
      <button type="button" className="btn" disabled={cur <= 1} onClick={() => onChange(Math.max(0, offset - limit))}>
        {t("prev")}
      </button>
      <span>
        {t("page")} {cur} {t("of")} {pages} · {total} {t("total")}
      </span>
      <button type="button" className="btn" disabled={cur >= pages} onClick={() => onChange(offset + limit)}>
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
