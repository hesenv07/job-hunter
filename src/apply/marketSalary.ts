import { USD_PER } from "../match/salary.js";

/**
 * Reference table: approximate average annual GROSS salary of a senior software engineer / tech
 * lead per country, in LOCAL currency. Source: approximate 2025 public salary-survey medians
 * (national statistics offices' ICT pay data, Stack Overflow / Levels.fyi / Glassdoor style
 * medians, rounded). These are rough anchors, not quotes: UPDATE YEARLY.
 */
export interface MarketEntry { currency: string; annual: number; names: string[] }

export const MARKET_SALARY: Record<string, MarketEntry> = {
  US: { currency: "USD", annual: 165_000, names: ["united states", "usa", "u s a", "us", "america"] },
  CA: { currency: "CAD", annual: 120_000, names: ["canada"] },
  UK: { currency: "GBP", annual: 85_000, names: ["united kingdom", "uk", "great britain", "england", "scotland", "wales", "northern ireland", "britain"] },
  IE: { currency: "EUR", annual: 90_000, names: ["ireland"] },
  DE: { currency: "EUR", annual: 80_000, names: ["germany", "deutschland"] },
  NL: { currency: "EUR", annual: 82_000, names: ["netherlands", "holland", "the netherlands"] },
  FR: { currency: "EUR", annual: 62_000, names: ["france"] },
  ES: { currency: "EUR", annual: 50_000, names: ["spain"] },
  PT: { currency: "EUR", annual: 45_000, names: ["portugal"] },
  IT: { currency: "EUR", annual: 52_000, names: ["italy"] },
  PL: { currency: "PLN", annual: 280_000, names: ["poland"] },
  CZ: { currency: "CZK", annual: 1_500_000, names: ["czech republic", "czechia"] },
  SE: { currency: "SEK", annual: 750_000, names: ["sweden"] },
  NO: { currency: "NOK", annual: 850_000, names: ["norway"] },
  DK: { currency: "DKK", annual: 700_000, names: ["denmark"] },
  FI: { currency: "EUR", annual: 70_000, names: ["finland"] },
  CH: { currency: "CHF", annual: 130_000, names: ["switzerland"] },
  AT: { currency: "EUR", annual: 70_000, names: ["austria"] },
  BE: { currency: "EUR", annual: 68_000, names: ["belgium"] },
  EE: { currency: "EUR", annual: 55_000, names: ["estonia"] },
  LT: { currency: "EUR", annual: 52_000, names: ["lithuania"] },
  LV: { currency: "EUR", annual: 50_000, names: ["latvia"] },
  AE: { currency: "AED", annual: 360_000, names: ["united arab emirates", "uae", "dubai", "abu dhabi"] },
  SA: { currency: "SAR", annual: 300_000, names: ["saudi arabia", "saudi", "riyadh"] },
  QA: { currency: "QAR", annual: 340_000, names: ["qatar", "doha"] },
  TR: { currency: "TRY", annual: 1_200_000, names: ["turkey", "turkiye", "istanbul"] },
  IL: { currency: "ILS", annual: 480_000, names: ["israel", "tel aviv"] },
  SG: { currency: "SGD", annual: 120_000, names: ["singapore"] },
  JP: { currency: "JPY", annual: 9_000_000, names: ["japan", "tokyo"] },
  AU: { currency: "AUD", annual: 150_000, names: ["australia"] },
  NZ: { currency: "NZD", annual: 130_000, names: ["new zealand"] },
};
export const MARKET_DEFAULT: MarketEntry = { currency: "USD", annual: 85_000, names: [] };

const normLoc = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const US_STATE = /\b(ca|ny|tx|wa|ma|fl|il|co|va|ga|nc|pa|oh|az|nj|or|mn|mi)\b/;

/** Country code from a free-text job location ("Berlin, Germany", "Remote - EU", "Austin, TX"), or null. */
export function detectCountry(location: string | null | undefined): string | null {
  if (!location) return null;
  const n = ` ${normLoc(location)} `;
  let best: { code: string; len: number } | null = null;
  for (const [code, e] of Object.entries(MARKET_SALARY)) {
    for (const name of e.names) {
      if (n.includes(` ${name} `) && (!best || name.length > best.len)) best = { code, len: name.length };
    }
  }
  if (best) return best.code;
  if (/,\s*[A-Z]{2}\b/.test(location) && US_STATE.test(n.trim())) return "US";
  return null;
}

export const noDashes = (s: string): string => s.replace(/(\d)\s*[–—]\s*(\d)/g, "$1 to $2").replace(/\s*[–—]\s*/g, " - ");

/** 3 significant digits, e.g. 118,750 -> 119,000; 9,876,543 -> 9,880,000. */
export function roundNice(x: number): number {
  if (x <= 0) return 0;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(x)) - 2);
  return Math.round(x / mag) * mag;
}

export function convert(amount: number, from: string, to: string): number | null {
  const a = USD_PER[from.toUpperCase()], b = USD_PER[to.toUpperCase()];
  if (!a || !b) return null;
  return (amount * a) / b;
}

export interface OnsiteEstimate { amount: number; currency: string; basis: "posted_max" | "market" }

/**
 * Annual figure to quote for an onsite / relocation job.
 * - Posting lists a range: its upper bound, in the posting currency (never above the posted max).
 * - Otherwise: country market average x multiplier (default 1.5), floored at floorUsd (default 54,000 USD/yr
 *   converted to the local currency).
 */
export function onsiteEstimate(
  job: { location?: string | null; salaryMin?: number | null; salaryMax?: number | null; salaryCurrency?: string | null } | undefined,
  opts: { multiplier?: number; floorUsdYear?: number } = {},
): OnsiteEstimate {
  const posted = job?.salaryMax ?? job?.salaryMin ?? null;
  if (posted && posted >= 1000) return { amount: posted, currency: (job?.salaryCurrency ?? "USD").toUpperCase(), basis: "posted_max" };
  const code = detectCountry(job?.location);
  const m = (code && MARKET_SALARY[code]) || MARKET_DEFAULT;
  const mult = opts.multiplier ?? 1.5;
  const floorUsd = opts.floorUsdYear ?? 54_000;
  const floorLocal = convert(floorUsd, "USD", m.currency) ?? floorUsd;
  return { amount: roundNice(Math.max(m.annual * mult, floorLocal)), currency: m.currency, basis: "market" };
}
