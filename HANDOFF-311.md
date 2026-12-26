# datamap.nyc/311 — Handoff (Dec 25, 2026)

The 311 route: NYC 311 service requests (Socrata dataset `erm2-nwe9`, 2020 to present). It's built in Discord #311 (channel 1480406060580999229). See `HANDOFF.md` for the rest of datamap.

- **Live:** https://datamap.nyc/311 (heatmap is the default) · Index: https://datamap.nyc/311?view=index
- **Deploy:** `git push origin master`. Vercel builds on push. The Vercel CLI token in the workspace notes is invalid (checked Dec 24).
- **Latest 311 commits:** `c95e7da` (radar removed, Index added), `c1cf424` (Index mobile legibility).

## Views (sidebar toggle order)
1. **Map** (`HeatmapView.tsx`): the default. Complaint chips act as single-select radio buttons.
2. **Index** (`IndexView.tsx` + `IndexView.css`): NEW. A plain, searchable ledger. Bo's brief: "imagine Mayor Mamdani finding this helpful to understand the city."
3. **Day/Month chart** (`BarChart.tsx`, `MonthChart.tsx`): shows the right-hand feed panel.
4. **Trends** (`TrendsChart.tsx`): 1Y / overlay / continuous. Uses the static `public/data/311_year_YYYY.json` files.

The **Radar view was removed** on Dec 24 (Bo: "always been a bit fake"). `RadarCanvas.tsx` and `radar/coordinates.ts` are deleted. The folder is still called `src/radar/` and the entry component is still `RadarApp.tsx`. I haven't renamed them, to keep the diff small. The UI title is now "NYC 311 · SERVICE REQUESTS".

## Index view: how it works
- Everything is a live Socrata query through the `/api/311` proxy (`vercel.json` rewrite, plus the Vite dev proxy). There's no backend.
- **Anchor date:** `$select=max(created_date)`. Ranges (latest day / 7 / 30 / 90 days / 1y) count back from the newest record, because Open Data lags 1–2 days. The UI says "through <date>".
- **Filters:** `$q` full-text search (address, street, type, resolution text), borough, council district (1–51, zero-padded `'04'`), agency, open/closed (`status!='Closed'` vs `='Closed'`), and complaint type (synced both ways with the sidebar chips).
- **Facet queries run in parallel** with the table, each skipping its own filter: status counts (these give the total and % closed), the top 8 types, and the top 25 agencies.
- **Paging:** 100 rows per page via `$offset`. CSV export links straight to `erm2-nwe9.csv` with the same where clause (`$limit=50000`).
- **Row detail:** resolution_description ("How the city responded"), reported and closed times plus time to close, agency (click to filter), community board, council district (click to filter), precinct, "All requests at this address" (sets `$q`), Google Maps, raw record.
- **URL state:** `?view=index&q=&range=&borough=&status=&agency=&type=&district=&sort=`. Defaults are omitted, so links are shareable. Switching away from Index strips these params.
- **Encoding gotcha:** never use URLSearchParams for Socrata keys, because it encodes `$`. Use `enc()`, which also encodes `'` as %27. Escape literals with `lit()` (doubles single quotes).
- **Performance:** queries over a 7-day window return in under a second. A 1-year `$q` search can take several seconds, and one test request took longer than that. Count over 7 days took about 5s once (cold).

## Mobile
- At ≤768px the rows become cards (type + status pill / descriptor / address / borough·zip / date). Filters wrap into a 2-column grid. The whole `.ix` container scrolls. The search input is 16px so iOS doesn't zoom. Tested in a 390×844 browser viewport, not on an actual phone.
- At 769–1180px the agency column is hidden and the detail goes to one column.

## Fixed along the way
- `.feed-panel--hidden` lost to a later `.feed-panel{display:flex}` rule, so the feed was showing on the heatmap. The selector is now `.feed-panel.feed-panel--hidden`.

## Known issues / ideas (not done)
- Pre-existing ESLint errors in `RadarApp.tsx` (`any` in the trends feed, unused `e`). `tsc` passes. Separately, uncommitted work from another session in `src/App.tsx` / `layers.ts` / `ramp.ts` currently fails `tsc` (unused `GRAY_LEGEND`). That isn't 311, so don't commit it blindly.
- Ideas Bo might like next: a median time-to-close stat (needs client-side sampling, since SoQL can't do date diffs easily), a "still open longest" sort, a community board filter, a "this week vs last week" delta per type, and a printable/brief view for officials.
- Possible rename: `src/radar` → `src/311`.
