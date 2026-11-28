// Salary floor: exclude jobs whose STATED maximum pay is below the founder's minimum.
// Unknown salary stays allowed. Static FX table (approximate, USD per 1 unit).
import { parseSalaryText } from "../sources/util.js";

export const USD_PER: Record<string, number> = {
  USD: 1, EUR: 1.08, GBP: 1.27, CHF: 1.13, CAD: 0.73, AUD: 0.66, NZD: 0.6, SEK: 0.095, NOK: 0.093, DKK: 0.145,
  PLN: 0.25, CZK: 0.043, HUF: 0.0027, RON: 0.22, BGN: 0.55, TRY: 0.03, ILS: 0.27, AED: 0.27, SAR: 0.27, QAR: 0.27,
  INR: 0.012, PKR: 0.0036, BRL: 0.18, MXN: 0.055, ARS: 0.001, CLP: 0.0011, COP: 0.00025, ZAR: 0.055, NGN: 0.00065,
  JPY: 0.0067, CNY: 0.14, HKD: 0.128, SGD: 0.74, KRW: 0.00073, TWD: 0.031, PHP: 0.017, IDR: 0.000063, MYR: 0.21,
  THB: 0.028, VND: 0.00004, UAH: 0.024, RUB: 0.011, KZT: 0.002, GEL: 0.37, AZN: 0.59, AMD: 0.0026, EGP: 0.02,
};

/** Converts an amount for a period into USD per month. hourly x160, daily x21, weekly x4.33, yearly /12. */
export function toMonthlyUsd(amount: number, currency: string | null | undefined, period: "hour" | "day" | "week" | "month" | "year" = "year"): number | null {
  const rate = USD_PER[(currency ?? "USD").toUpperCase()];
  if (!rate || !Number.isFinite(amount) || amount <= 0) return null;
  const perMonth = period === "hour" ? amount * 160 : period === "day" ? amount * 21 : period === "week" ? amount * 4.33 : period === "month" ? amount : amount / 12;
  return Math.round(perMonth * rate);
}

/**
 * Stored job salaries are annual (sources annualise). Values < 1000 are ambiguous
 * (hourly figure stored as-is?) and are treated as unknown.
 */
export function jobMaxMonthlyUsd(job: { salaryMin: number | null; salaryMax: number | null; salaryCurrency: string | null; title?: string; location?: string }): number | null {
  let max = job.salaryMax ?? job.salaryMin;
  let cur = job.salaryCurrency;
  if (!max) {
    // e.g. HN "REMOTE (worldwide); $3,000–4,000/month" in the location or title
    const txt = `${job.title ?? ""} | ${job.location ?? ""}`;
    if (/[$€£]|\b(USD|EUR|GBP)\b/.test(txt)) {
      const p = parseSalaryText(txt);
      max = p.max ?? p.min;
      cur = p.currency ?? "USD";
    }
  }
  if (!max || max < 1000) return null;
  return toMonthlyUsd(max, cur, "year");
}

export function belowSalaryFloor(job: Parameters<typeof jobMaxMonthlyUsd>[0], minMonthlyUsd: number): { below: boolean; monthlyUsd: number | null } {
  const m = jobMaxMonthlyUsd(job);
  return { below: m !== null && minMonthlyUsd > 0 && m < minMonthlyUsd, monthlyUsd: m };
}
