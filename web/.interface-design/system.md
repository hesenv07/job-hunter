# Job Hunter dashboard: design system

## Direction: the dispatch office
The founder opens this between work blocks, morning and evening, to see what his agent posted abroad
overnight, finish the hand-offs the agent could not, read replies, and confirm the agent is safe.
World: airmail, postmarks, outbound and inbound mail, registered hand-off. Mode: Operate, so the
world lives in precise details; patterns stay familiar.

- **Signature: the airmail border.** Anything that needs the founder's own hand wears a full
  airmail envelope edge (red/blue diagonal stripes, 5px, `.airmail`): the Today queue and
  `needs_founder` application letters. When the queue is empty the border drops to a plain hairline;
  the stripe means "this needs you", never decoration.
- **Postmark.** The last run is a rotated circular cancellation stamp (`<Postmark>` in ui.tsx).
- **Brand mark.** A small envelope with an airmail edge in the rail.

Rejected defaults: KPI box grid (became an inline ledger + funnel), shouting colored status banner
(became a state plate with LED + controls), pill top nav (became a rail grouped
Göndərilən / Gələn / Masa with live counts), uppercase grey table headers (sentence case), middle-dot
meta strings (commas), unicode glyph icons (one drawn SVG set).

## Tokens (styles.css :root, dark via prefers-color-scheme)
| token | light | dark | role |
|---|---|---|---|
| --paper | #f2f4f8 | #0c111d | page ground, bond paper with blue cast / ink-pot night |
| --sheet | #ffffff | #131a29 | panels, letters |
| --sheet-sunk | #f6f7fa | #101623 | table heads, wells |
| --field | #f7f8fb | #0e1420 | inputs (inset) |
| --ink / -2 / -3 / -4 | #121a2e / #39435c / #5a6379 / #8b93a7 | #e8ebf3 / #bcc3d4 / #939cb2 / #5f6880 | text tiers (4 = disabled, zero values) |
| --rule / -soft / -strong | ink at .10 / .06 / .20 | .09 / .05 / .18 | hairlines |
| --airmail | #2140b4 | #93a9ff | the one accent: primary action, selection, links |
| --airmail-red | #c4303c | #ff7d86 | envelope stripe, destructive (kill switch), errors |
| --stamp | #1c7448 | #74d19f | done, ready, interview |
| --registered | #8f5300 (+ line #e2a33a) | #f1c16a | "needs you" amber |
Each colour has a `-wash` tint for chips and alerts.

## Type
Overpass Variable (self-hosted via @fontsource-variable/overpass; CSP is default-src 'self').
Highway Gothic lineage: road signs, travel. Covers Azerbaijani (ə ğ ı İ ş). One family.
Base 15px, ratio ~1.2: 12.5 meta · 13.5 labels · 15 body · 18 h2 · 24 queue h2 · 32 h1 · 34 ledger
figures · 56 queue count. Weight carries hierarchy (500 / 600-650 / 700-760 / 800 for hero figures).
Tabular numerals on all figures. Negative tracking only on 24px+.

## Depth, space, radius
Borders-only plus paper shifts; no drop shadows (only the selected tab gets a 1px lift).
Spacing base 4px; panels 20-22px padding, sections 20px apart, queue 24-26px.
Radius: 5 small, 7-8 controls/buttons, 9 alerts/wells, 14 panels and letters.

## Layout
- Shell: 248px rail (same ground as page, hairline right) + content max 1180px.
  ≤960px: rail becomes a sticky top bar (brand, state), nav scrolls horizontally with an
  airmail-blue underline on the current item.
- Today, in order: header with Azerbaijani date (fmtDay, locale-independent) → control strip
  (LED state, next run, run dry / run real / pause / kill) → setup alert if a required item is
  missing → ledger (6 figures, hairline columns; zero values dim, "needs" amber, interviews green)
  → queue (focal, 1.65fr) beside summary + recent replies → last run (postmark, facts, funnel,
  sources) beside AI tokens → setup checklist and all-time totals.
  ≤640px the page reorders visually: ledger and queue come before the controls.
- Lists (Applications, Email-lər, Cavablar) are "letters": sheet, 14px radius, head with title +
  tags, a meta row, actions.
- Settings: section title left (220px, sticky) and fields right, inside one sheet; sticky savebar.

## Components
- Button: 40px h, 11/15/9 padding (Overpass sits low, bottom padding is 2px less), 8px radius,
  14.5/600. Variants: primary (airmail), default, quiet, danger (red outline, wash on hover),
  sm 34px, big 46px. Press scale .97.
- Chip: 12.5/650, pill, wash background; StatusChip maps raw codes to Azerbaijani labels (st_* keys)
  with the raw code as a tooltip.
- ScoreBadge: number over a 3px meter, coloured by threshold.
- Icons: ui.tsx `Icon`, 16px grid, 1.5 stroke, round caps.
- Loading: shimmer skeleton (static under reduced motion). Empty: dashed box.

## Motion
150-220ms, ease cubic-bezier(.23,1,.32,1). One page-in fade of 4px; bar widths ease. All movement is
inside prefers-reduced-motion: no-preference.
