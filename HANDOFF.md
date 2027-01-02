# datamap.nyc — Handoff (Dec 20, 2026)

Parcel-level suitability mapping for New York City: a web take on Ian McHarg's acetate overlays. Open civic data is layered onto every one of NYC's ~857k tax parcels, and you can combine layers into weighted composites. In conversation Bo calls it "the NYC suitability mapping."

- **Live:** https://datamap.nyc (it also hosts /permits)
- **Repo:** git@github.com:ziggy2socks/datamap-nyc.git (SSH remote). Vercel **deploys from GitHub on push**. The Vercel CLI token from OpenClaw's notes returned "Not authorized" (Dec 9), so deploy by pushing.
- **History:** the project was built with OpenClaw (Discord #datamap) and with Claude Code sessions. This file replaces that chat history.

## 311 route
See **HANDOFF-311.md**. As of Dec 25: radar view removed, searchable Index view added (`?view=index`).

## Before you start
- **The local copy is 6 commits behind origin.** A GitHub Action (`.github/workflows/bake-forecast.yml`, cron `0 2 * * *`) commits baked 7-day forecast tiles every night. Run `git pull` first.
- **One uncommitted change:** `public/data/soil_globe_texture_forecast.bin`, a stale local forecast bake. It's probably safe to discard (`git checkout -- public/data/soil_globe_texture_forecast.bin`) before pulling, but check with Bo if unsure.

## Stack
- Vite + React + TypeScript; MapLibre GL + PMTiles. The basemap is OpenFreeMap vector tiles (CARTO rasters became API-key gated, Dec 6).
- `vercel.json` rewrites `/api/permits`, `/api/jobs` and `/api/restaurants` to NYC Open Data (Socrata).
- The data pipeline is Python in `scripts/` (numpy only), with `tippecanoe` for tiles. Parcels come from `parcels_polygon_v2` on R2: every lot at z14–15, gzip tiles, no thinning. Key scripts: `build_parcel_data.py`, `build_park_v2.py`, `build_canopy.py`, `build_access.py`, `build_school_zones.py`, `build_transit_net.py` (subway + bus timetable for the commute tool), `build_polygon_tiles.py`, `build_block_tiles.py`, `pack_parcel_metrics.py`, and the `bake-forecast-*.py` / ERA5 scripts for the soil and weather globe.
- `parcels.pmtiles` (~174 MB) isn't in git. Rebuild it with the pipeline, or point `VITE_PMTILES_URL` in `.env.local` at the hosted file.
- Commands: `npm run dev`, `npm run build`, then `git push` to deploy.

## Current state (most recent first)
- **Dec 15:** Park access v2 (acreage spread over the park edge, measured land area, highways excluded). The "goodness" layers now use the arborregions colour ramp (cream → gold → forest, teal at the top 20%). The test layer was removed.
- **Dec 13:** Land use uses the standard NYC DCP land-use colours.
- **Dec 9:** The school layer shows elementary schools only, painted per parcel (`el_ela_pct`) with zone outlines on top. The default view is basemap off, no layers, every block and parcel in light grey; `?basemap` starts with the basemap on. Ambient sound is muted by default. Fixed the permits/crashes borough filter: NYC Open Data switched boroughs to Title Case, so the filter is now case-insensitive with `upper(borough)`.
- **Dec 7–8:** Added tree canopy, transit access, walkability and parcel-level commute time (overlays that use commute time share a destination picker). Monochrome overlays. Mobile layout with a layer drawer and a parcel bottom sheet. Basemap-off "paper" mode (`?paper`): parcels on white, labels drawn above the data. Park and open-space parcels are left unscored for canopy.

## Design rules (from Bo)
- An academic, architectural look: monochrome and Swiss editorial, legible at every zoom. Inter for the UI, JetBrains Mono for data.
- The city should read even with nothing selected (grey parcels and blocks).
- The colour ramps are shared with arborregions on purpose, to keep the family of projects visually consistent.
- Every score is an analytical tool, not a recommendation. Keep sources citable (see README).

## Known issues and loose ends
- **The Vercel CLI token is expired.** Deploy via a GitHub push.
- **isometric-permits (permitpulse.nyc)** got the same borough-case fix on Dec 9, but it was committed locally only. Its remote is https with no credentials. Unless it has since been pushed, permitpulse may show 0 permits when filtered by borough. Check that repo.
- **The sound button** only appears after the first user interaction. Bo was offered making it visible on load.
- **Large JS chunks** (over 500 kB): Vite warns. Code-splitting hasn't been done.
- **Related idea, not built:** an "NYC Builds" permit time-lapse video (May 2026; black-and-white accumulation map of 2000–2025 new-building and demolition permits; data pull scripts were written in OpenClaw). The `projects/nyc-builds/` folder exists.

## Next steps
1. `git pull` and confirm the local build works.
2. Ask Bo what he wants next. No open request was pending in #datamap as of Dec 15.
3. Push the permitpulse fix if it's still unpushed (ask Bo first).
