/**
 * /find — "Where in New York would you feel at home?"
 *
 * The NYC edition of Genius Loci's place finder. Twelve one-tap questions
 * set preference bands on datamap's block layers; the map re-ranks after
 * every answer (violet = best fit) and the reveal names neighbourhoods.
 * Everything runs in the browser; answers live in the URL hash.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import { basemapStyle } from '../basemap';
import {
  loadData, QS, NUDGES, NOUN_ORDER, PERSONAS, prefs, scoreAll, ranks, shortlist, reasons, median, emptyState, COMMUTE, WORK_CUSTOM,
  type Data, type State, type Pref, type Pick, type Field,
} from './engine';
import { blockCommutes } from './commute';
import './find.css';

const NYC: [[number, number], [number, number]] = [[-74.26, 40.49], [-73.70, 40.92]];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PHONE = matchMedia('(max-width: 800px)');
// Rank → colour, Genius Loci's match table (percentile stops).
const MATCH: [number, string][] = [[0, '#fff4ed'], [0.6, '#ffb295'], [0.82, '#ff695c'], [0.93, '#ff3972'], [0.975, '#d01aca'], [0.994, '#7925ff'], [1, '#4100ae']];
const TONE: Partial<Record<Field, string>> = {   // tile accents: the layer's Daylight hue
  walk: '#8134ed', transit: '#1365bb', park: '#00969c', canopy_r: '#00a17c', cool: '#f33840', air: '#0089c6',
  quiet: '#a935d0', grocery: '#ff303d', flood: '#1764ff', school: '#0c93b1', floors: '#e63455', year: '#2a5df5',
  dens: '#ec1365', rent: '#ff6565', age: '#a935d0', degree: '#00969c', commute: '#2247e8',
};

let pmtilesReady = false;
function ensurePmtiles() {
  if (pmtilesReady) return;
  maplibregl.addProtocol('pmtiles', new Protocol().tile);
  pmtilesReady = true;
}

type Screen = { kind: 'intro' } | { kind: 'q'; i: number } | { kind: 'deal' } | { kind: 'results' };
interface Result { ps: Pref[]; top: Pick[]; wild: Pick | null; fitAcres: number }

// ── URL hash ───────────────────────────────────────────────────────────────
function writeHash(s: State, d: Data | null) {
  const h = new URLSearchParams();
  const a = Object.entries(s.ans).filter(([, v]) => v.length).map(([q, v]) => q + '.' + v.join('-')).join(',');
  if (a) h.set('a', a);
  if (s.deal) h.set('d', s.deal);
  if (s.nudges.length) h.set('n', s.nudges.map(n => `${n.k}:${Math.round(n.v * 100) / 100}`).join(','));
  if (s.love && d) h.set('l', [d.lat[s.love.i].toFixed(5), d.lon[s.love.i].toFixed(5), s.love.name].join(','));
  if (s.work) h.set('w', [s.work.lat.toFixed(5), s.work.lon.toFixed(5), s.work.name].join(','));
  if (s.bus) h.set('bus', '1');
  history.replaceState(null, '', location.pathname + (h.toString() ? '#' + h : ''));
}
function readHash(d: Data): State | null {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('a') && !h.has('l')) return null;
  const s = emptyState();
  for (const part of (h.get('a') ?? '').split(',').filter(Boolean)) {
    const [q, v] = part.split('.'); const Q = QS.find(x => x.id === q);
    if (Q) s.ans[q] = v.split('-').map(Number).filter(k => Q.choices[k]);
  }
  s.deal = h.get('d');
  s.nudges = (h.get('n') ?? '').split(',').filter(Boolean).map(x => { const [k, v] = x.split(':'); return { k, v: +v }; }).filter(n => NUDGES.some(x => x.k === n.k) && Number.isFinite(n.v));
  const l = h.get('l');
  if (l) { const [la, lo, ...name] = l.split(','); s.love = { name: name.join(',') || 'that block', i: nearest(d, +la, +lo) }; }
  const w = h.get('w');
  if (w) { const [la, lo, ...name] = w.split(','); if (Number.isFinite(+la) && Number.isFinite(+lo)) s.work = { name: name.join(',') || 'work', lat: +la, lon: +lo }; }
  s.bus = h.get('bus') === '1';
  // Older links: a hub answer without w=
  const wk = s.ans.work?.[0], hub = wk != null ? QS.find(q => q.id === 'work')!.choices[wk] : undefined;
  if (!s.work && hub?.dest) s.work = { name: hub.t, lon: hub.dest[0], lat: hub.dest[1] };
  return s;
}
// GeoSearch hit → "350 5th Avenue, Manhattan"
type GeoFeature = { properties: { name?: string; label: string; borough?: string }; geometry: { coordinates: [number, number] } };
const tidy = (x: string) => x === x.toUpperCase()
  ? x.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(\d+) (Avenue|Street|Place|Road)\b/g, (_, n, w) => `${n}${ord(+n)} ${w}`)
  : x;
const ord = (n: number) => (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
function geoHit(f: GeoFeature) {
  const name = tidy(f.properties.name ?? f.properties.label.split(',')[0]);
  return { label: f.properties.borough ? `${name}, ${f.properties.borough}` : f.properties.label.replace(/, USA$/, ''), lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
}
function nearest(d: Data, lat: number, lon: number) {
  let best = 0, bd = Infinity; const k = Math.cos(lat * Math.PI / 180);
  for (let i = 0; i < d.n; i++) { const dx = (d.lon[i] - lon) * k, dy = d.lat[i] - lat, q = dx * dx + dy * dy; if (q < bd) { bd = q; best = i; } }
  return best;
}

function archetype(s: State): { pre: string; title: string; line: string } {
  if (s.love) return { pre: 'Kindred spirits of', title: s.love.name, line: 'Blocks that share its buildings, streets, greenery, rent and neighbors. Measured, not guessed.' };
  const pick = (qid: string, f: 'adj' | 'noun') => (s.ans[qid] ?? []).map(k => QS.find(q => q.id === qid)!.choices[k][f]).find(Boolean);
  const adj = pick('block', 'adj') ?? 'Five-Borough';
  const nouns: string[] = [];
  for (const q of QS) for (const k of s.ans[q.id] ?? []) { const n = q.choices[k].noun; if (n) nouns.push(n); }
  const dealNoun = s.deal ? pick(s.deal, 'noun') : undefined;
  nouns.sort((x, y) => +(y === dealNoun) - +(x === dealNoun) || NOUN_ORDER.indexOf(x) - NOUN_ORDER.indexOf(y));
  const noun = nouns[0] ?? 'New Yorker';
  const wants = QS.filter(q => s.ans[q.id]?.length).map(q => ({
    w: Math.max(0, ...s.ans[q.id].flatMap(k => q.choices[k].set.map(b => b[3]))) * (s.deal === q.id ? 2 : 1),
    say: s.ans[q.id].map(k => q.choices[k].say).filter(Boolean).join(' and '),
  })).filter(x => x.say).sort((a, b) => b.w - a.w).slice(0, 3).map(x => x.say);
  const line = wants.length ? `You want ${wants.length > 1 ? wants.slice(0, -1).join(', ') + ' and ' + wants[wants.length - 1] : wants[0]}.` : '';
  return { pre: 'You’re', title: `The ${adj} ${noun}`, line };
}

/** Seeded random numbers (same drawing every render). */
function rng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** A little street elevation from the neighbourhood's real numbers. */
function Elevation({ d, rows, seed }: { d: Data; rows: number[]; seed: number }) {
  const floors = median(d, 'floors', rows), canopy = median(d, 'canopy', rows), dens = median(d, 'dens', rows);
  const rnd = rng(seed * 2654435761);
  const h = Math.max(1, Math.min(30, floors || 2));
  const parts: string[] = []; let x = 0;
  const gap = dens < 0.6 ? 14 : dens < 2 ? 2 : 0;
  while (x < 320) {
    const w = (dens < 0.6 ? 26 : dens < 2 ? 18 : 30) + rnd() * 10;
    const fl = Math.max(1, Math.round(h * (0.7 + rnd() * 0.6)));
    const bh = Math.min(108, fl * (h > 8 ? 3.4 : 9));
    parts.push(`<rect x="${x.toFixed(1)}" y="${(120 - bh).toFixed(1)}" width="${w.toFixed(1)}" height="${bh.toFixed(1)}" fill="white" stroke="url(#fg)" stroke-width="1.2"/>`);
    if (bh < 70) for (let r = 0; r < fl; r++) for (let c = 0; c < Math.max(1, Math.floor(w / 9)); c++)
      parts.push(`<rect x="${(x + 4 + c * 8).toFixed(1)}" y="${(120 - bh + 5 + r * 9).toFixed(1)}" width="3" height="4" fill="url(#fg)" opacity=".55"/>`);
    x += w + gap;
  }
  const trees = Math.round((canopy || 0) / 5);
  for (let t = 0; t < trees; t++) {
    const tx = rnd() * 320, r = 7 + rnd() * 7;
    parts.push(`<circle cx="${tx.toFixed(1)}" cy="${(120 - r - 4).toFixed(1)}" r="${r.toFixed(1)}" fill="#e8fbe9" stroke="#00a17c" stroke-width="1.1"/><line x1="${tx.toFixed(1)}" x2="${tx.toFixed(1)}" y1="${(120 - 4).toFixed(1)}" y2="120" stroke="#00a17c"/>`);
  }
  return <svg className="elev" viewBox="0 0 320 124" preserveAspectRatio="xMidYMax slice" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: `<defs><linearGradient id="fg"><stop stop-color="#ff762a"/><stop offset=".35" stop-color="#ff3062"/><stop offset=".7" stop-color="#a322fa"/><stop offset="1" stop-color="#315aff"/></linearGradient></defs>${parts.join('')}<line x1="0" x2="320" y1="120.5" y2="120.5" stroke="#101525"/>` }} />;
}

export default function FindApp() {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const shown = useRef<Map<number, number>>(new Map());      // row → quantised rank drawn
  const idType = useRef<'string' | 'number'>('string');
  const lead = useRef<maplibregl.Marker | null>(null);
  const pins = useRef<maplibregl.Marker[]>([]);
  const scoreBuf = useRef<Float32Array<ArrayBuffer> | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [s, setS] = useState<State>(emptyState);
  const [screen, setScreen] = useState<Screen>({ kind: 'intro' });
  const [dir, setDir] = useState(1);
  const [chip, setChip] = useState<{ name: string; pct: number; area: string } | null>(null);
  const [caption, setCaption] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [veil, setVeil] = useState(false);
  const [hot, setHot] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [loveQ, setLoveQ] = useState('');
  const [loveHits, setLoveHits] = useState<{ label: string; lat: number; lon: number }[]>([]);
  const [workQ, setWorkQ] = useState('');
  const [workHits, setWorkHits] = useState<{ label: string; lat: number; lon: number }[]>([]);
  const [routing, setRouting] = useState(false);

  const say = useCallback((t: string) => { setToast(t); setTimeout(() => setToast(null), 2600); }, []);

  // ── load data + map ────────────────────────────────────────────────────
  useEffect(() => { document.title = 'Where in New York would you feel at home? · datamap.nyc'; loadData().then(setData).catch(e => { console.error(e); setErr('Couldn’t load the city. Refresh to try again.'); }); }, []);
  useEffect(() => {
    ensurePmtiles();
    const map = new maplibregl.Map({
      container: mapEl.current!, style: basemapStyle('light'), bounds: NYC, fitBoundsOptions: { padding: 20 },
      dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true }, minZoom: 9,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      map.addSource('blocks', { type: 'vector', promoteId: 'bbl', url: `pmtiles://${location.origin}/data/parcels_blocks.pmtiles` });
      const firstSymbol = map.getStyle().layers.find(l => l.type === 'symbol')?.id;
      map.addLayer({
        id: 'find-blocks', type: 'fill', source: 'blocks', 'source-layer': 'parcels_blocks',
        paint: {
          'fill-color': ['case', ['<', ['coalesce', ['feature-state', 'r'], -1], 0], '#e9e7e2',
            ['interpolate', ['linear'], ['/', ['feature-state', 'r'], 1000], ...MATCH.flat()]] as unknown as maplibregl.DataDrivenPropertyValueSpecification<string>,
          'fill-opacity': 0.92,
        },
      }, firstSymbol);
      map.once('idle', () => {
        const f = map.querySourceFeatures('blocks', { sourceLayer: 'parcels_blocks' })[0];
        if (f && typeof f.id === 'number') idType.current = 'number';
        setMapReady(true);
      });
    });
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  /** Paint ranks onto the blocks (only the ones that changed). */
  const paint = useCallback((r: Float32Array | null) => {
    const map = mapRef.current; if (!map || !data) return;
    const drawn = shown.current;
    for (let i = 0; i < data.n; i++) {
      const q = r && Number.isFinite(r[i]) ? Math.round(r[i] * 1000) : -1;
      if ((drawn.get(i) ?? -1) === q) continue;
      drawn.set(i, q);
      const b = data.block[i];
      map.setFeatureState({ source: 'blocks', sourceLayer: 'parcels_blocks', id: idType.current === 'number' ? b : String(b) }, { r: q });
    }
  }, [data]);

  const setLead = useCallback((lat: number | null, lon?: number) => {
    lead.current?.remove(); lead.current = null;
    if (lat == null || !mapRef.current) return;
    const el = document.createElement('div'); el.className = 'lead-pin';
    lead.current = new maplibregl.Marker({ element: el }).setLngLat([lon!, lat]).addTo(mapRef.current);
  }, []);
  const clearPins = () => { pins.current.forEach(m => m.remove()); pins.current = []; };

  // Fill data.v.commute for the state's workplace + mode (cached per key).
  const commuteFor = useRef('');
  const ensureCommute = useCallback(async (st: State) => {
    if (!data || !st.work) return;
    const key = `${st.work.lon},${st.work.lat},${st.bus}`;
    COMMUTE.name = st.work.name; COMMUTE.bus = st.bus;
    if (commuteFor.current === key) return;
    setRouting(true);
    try {
      data.v.commute = await blockCommutes(data, st.work.lon, st.work.lat, st.bus);
      commuteFor.current = key;
    } catch (e) { console.error('commute', e); say('Couldn’t work out commutes. The rest still counts.'); }
    finally { setRouting(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const compute = useCallback((st: State) => {
    if (!data) return null;
    const ps = prefs(st, data);
    if (!ps.length) return null;
    scoreBuf.current ??= new Float32Array(data.n);
    const sc = scoreAll(data, ps, scoreBuf.current);
    return { ps, sc, ...ranks(sc) };
  }, [data]);

  // ── intro: the map cycles through other people's New Yorks ──────────────
  useEffect(() => {
    if (screen.kind !== 'intro' || !data || !mapReady || location.hash) return;
    let k = 0;
    const show = () => {
      const [who, ans] = PERSONAS[k++ % PERSONAS.length];
      const c = compute({ ...emptyState(), ans });
      if (!c) return;
      paint(c.r); setCaption(who);
    };
    show();
    const t = setInterval(show, REDUCED ? 6000 : 3400);
    return () => { clearInterval(t); setCaption(null); };
  }, [screen.kind, data, mapReady, compute, paint]);

  // Warm the timetable while the first questions are answered.
  const warmed = useRef(false);
  useEffect(() => {
    if (warmed.current || !data || screen.kind !== 'q') return;
    warmed.current = true;
    blockCommutes(data, -73.9840, 40.7549, false).catch(() => {});
  }, [data, screen.kind]);

  // Shared links open straight on the results.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !data || !mapReady) return;
    opened.current = true;
    const st = readHash(data);
    if (st) { setS(st); ensureCommute(st).then(() => reveal(st)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, mapReady]);

  // ── live re-rank while answering ────────────────────────────────────────
  const live = useCallback((st: State) => {
    const c = compute(st);
    if (!c || !data) { paint(null); setChip(null); setLead(null); return; }
    paint(c.r);
    const { top, fitAcres } = shortlist(data, c.sc, 1);
    const o = top[0];
    if (!o) { setChip(null); return; }
    setLead(o.lat, o.lon);
    const sq = fitAcres / 640;
    setChip({ name: o.name, pct: Math.round(data && c.sc[o.best] * 100), area: sq >= 1 ? `${sq >= 10 ? Math.round(sq) : sq.toFixed(1)} sq mi fit you 85%+` : sq > 0.02 ? `${Math.round(fitAcres)} acres fit you 85%+` : 'only a few blocks fit' });
  }, [compute, data, paint, setLead]);

  const go = (sc: Screen, d = 1) => { setDir(d); setScreen(sc); if (PHONE.matches) document.querySelector('.find-panel')?.scrollTo({ top: 0 }); };

  const choose = (qi: number, k: number) => {
    const q = QS[qi];
    let sel = (s.ans[q.id] ?? []).slice();
    if (q.multi) { sel = sel.includes(k) ? sel.filter(x => x !== k) : [...sel, k].slice(-q.multi); }
    else sel = [k];
    const c = q.choices[k];
    const work = q.id === 'work' ? (c.dest ? { name: c.t, lon: c.dest[0], lat: c.dest[1] } : null) : s.work;
    const st = { ...s, ans: { ...s.ans, [q.id]: sel }, work };
    setS(st);
    if (q.id === 'work' && work) { ensureCommute(st).then(() => { live(st); advance(qi, st); }); return; }
    live(st);
    if (!q.multi) setTimeout(() => advance(qi, st), REDUCED ? 0 : 180);
  };
  const chooseAddress = (qi: number, h: { label: string; lat: number; lon: number }) => {
    const st = { ...s, ans: { ...s.ans, work: [WORK_CUSTOM] }, work: { name: h.label.split(',')[0], lon: h.lon, lat: h.lat } };
    setS(st); setWorkQ(''); setWorkHits([]);
    ensureCommute(st).then(() => { live(st); advance(qi, st); });
  };
  const setBus = (bus: boolean) => {
    if (bus === s.bus) return;
    const st = { ...s, bus };
    setS(st);
    ensureCommute(st).then(() => { if (screen.kind === 'results') reveal(st); else live(st); });
  };
  const advance = (qi: number, st = s) => {
    if (qi + 1 < QS.length) go({ kind: 'q', i: qi + 1 });
    else {
      const got = QS.filter(q => (st.ans[q.id] ?? []).some(k => q.choices[k].set.length));
      if (got.length < 2) reveal(st); else go({ kind: 'deal' });
    }
  };
  const skip = (qi: number) => { const st = { ...s, ans: { ...s.ans, [QS[qi].id]: [] }, work: QS[qi].id === 'work' ? null : s.work }; setS(st); live(st); advance(qi, st); };
  const back = (qi: number) => {
    if (qi <= 0) return restart();
    const ans = { ...s.ans }; delete ans[QS[qi].id];
    const st = { ...s, ans, work: QS[qi].id === 'work' ? null : s.work }; setS(st); live(st); go({ kind: 'q', i: qi - 1 }, -1);
  };

  // ── reveal ─────────────────────────────────────────────────────────────
  function reveal(st: State) {
    if (!data) return;
    const c = compute(st);
    if (!c) { say('Answer at least one question and we’ll find your blocks.'); go({ kind: 'q', i: 0 }, -1); return; }
    setVeil(true);
    setTimeout(() => {
      paint(c.r);
      const { top, wild, fitAcres } = shortlist(data, c.sc, 5);
      setResult({ ps: c.ps, top, wild, fitAcres });
      setS(st); writeHash(st, data);
      setLead(null); setChip(null); clearPins();
      const all = wild ? [...top, wild] : top;
      all.forEach((p, k) => {
        const el = document.createElement('button');
        el.className = 'num-pin' + (k === 0 ? ' first' : '') + (p === wild ? ' wild' : '');
        el.textContent = p === wild ? '★' : String(k + 1);
        el.onclick = () => { setHot(k); document.querySelector(`.card[data-k="${k}"]`)?.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'nearest' }); };
        pins.current.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(mapRef.current!));
      });
      if (all.length) {
        const b = new maplibregl.LngLatBounds();
        all.forEach(p => b.extend([p.lon, p.lat]));
        mapRef.current?.fitBounds(b, { padding: PHONE.matches ? { top: 50, bottom: 70, left: 30, right: 30 } : 90, maxZoom: 13, duration: REDUCED ? 0 : 1100 });
      }
      go({ kind: 'results' });
      setVeil(false);
    }, REDUCED ? 0 : 650);
  }

  const restart = () => {
    const st = emptyState(); setS(st); setResult(null); clearPins(); setLead(null); setChip(null); setHot(null);
    history.replaceState(null, '', location.pathname);
    mapRef.current?.fitBounds(NYC, { padding: 20, duration: REDUCED ? 0 : 800 });
    go({ kind: 'intro' }, -1);
  };

  const nudge = (k: string) => {
    if (!data || !result?.top[0]) return;
    const has = s.nudges.some(n => n.k === k);
    const n = NUDGES.find(x => x.k === k)!;
    const v = median(data, n.f, result.top[0].rows);
    if (!has && !Number.isFinite(v)) return;
    const st = { ...s, nudges: has ? s.nudges.filter(x => x.k !== k) : [...s.nudges.filter(x => NUDGES.find(y => y.k === x.k)!.f !== n.f), { k, v }] };
    reveal(st);
  };

  // ── "start from a block you love" ───────────────────────────────────────
  useEffect(() => {
    if (loveQ.trim().length < 3) { setLoveHits([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`https://geosearch.planninglabs.nyc/v2/autocomplete?text=${encodeURIComponent(loveQ)}&size=5`).then(x => x.json());
        setLoveHits((r.features ?? []).map(geoHit));
      } catch { setLoveHits([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [loveQ]);
  useEffect(() => {
    if (workQ.trim().length < 3) { setWorkHits([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`https://geosearch.planninglabs.nyc/v2/autocomplete?text=${encodeURIComponent(workQ)}&size=5`).then(x => x.json());
        setWorkHits((r.features ?? []).map(geoHit));
      } catch { setWorkHits([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [workQ]);
  const startLove = (h: { label: string; lat: number; lon: number }) => {
    if (!data) return;
    const st = { ...emptyState(), love: { name: h.label.split(',')[0], i: nearest(data, h.lat, h.lon) } };
    setLoveQ(''); setLoveHits([]);
    reveal(st);
  };

  const share = async () => {
    try { await navigator.clipboard.writeText(location.href); say('Link copied. It opens these results.'); }
    catch { say('Copy the address bar to share these results.'); }
  };

  useEffect(() => {
    pins.current.forEach((m, k) => m.getElement().classList.toggle('hot', k === hot));
    const p = hot == null || !result ? null : (hot < result.top.length ? result.top[hot] : result.wild);
    if (p) mapRef.current?.flyTo({ center: [p.lon, p.lat], zoom: Math.max(mapRef.current.getZoom(), 13.2), duration: REDUCED ? 0 : 900 });
  }, [hot, result]);

  // ── keyboard: number keys pick answers ───────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (screen.kind !== 'q' || e.target instanceof HTMLInputElement) return;
      const k = Number(e.key) - 1;
      if (k >= 0 && k < QS[screen.i].choices.length) choose(screen.i, k);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const ready = !!data && mapReady;
  const progress = screen.kind === 'intro' ? 0 : screen.kind === 'q' ? (screen.i + 1) / (QS.length + 1) : screen.kind === 'deal' ? QS.length / (QS.length + 1) : 1;
  const arche = useMemo(() => archetype(s), [s]);

  return (
    <div className={`find at-${screen.kind}`}>
      <header className="find-top">
        <a className="wordmark" href="/find">datamap<span>·</span>nyc</a>
        <nav><a href="/suitability">Layer map ↗</a></nav>
      </header>
      <aside className="find-panel" aria-live="polite">
        <div className="progress" aria-hidden="true"><i style={{ width: `${progress * 100}%` }} /></div>
        <div className={`screen ${dir > 0 ? 'enter' : 'enter-back'}`} key={screen.kind + (screen.kind === 'q' ? screen.i : '')}>
          {screen.kind === 'intro' && (
            <div className="intro">
              <div className="micro"><i /> Place finder <span>Five boroughs</span></div>
              <h1>Where in New York would you feel <em>at home?</em></h1>
              <p className="summary">Pick the streets, trains and Saturday mornings you love. Watch 25,677 residential blocks narrow to the neighborhoods that fit.</p>
              <Skyline />
              <button className="cta" disabled={!ready} onClick={() => go({ kind: 'q', i: 0 })}>{err ?? (ready ? 'Find my block' : 'Loading the city…')}<span>→</span></button>
              <div className="run-info"><span>{QS.length} questions</span><span>About a minute</span></div>
              <div className="love">
                <label htmlFor="love">Or start from a block you love</label>
                <input id="love" type="search" placeholder="An address or a place, e.g. 7th Ave & 1st St, Brooklyn" value={loveQ} disabled={!ready} onChange={e => setLoveQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && loveHits[0]) startLove(loveHits[0]); }} />
                {loveHits.length > 0 && <ul>{loveHits.map(h => <li key={h.label}><button onClick={() => startLove(h)}>{h.label}</button></li>)}</ul>}
              </div>
              <details className="method"><summary>How matching works</summary>
                <p>Each answer sets a range on measured layers: building height and age, walkability, subway service and commute times, parks, street trees, summer heat, air, noise, flood risk, the zoned elementary school, rent and neighbors. Every residential tax block gets a score from how close it falls to your ranges. You can skip any question and count one answer double. Violet marks the highest-ranked blocks. A match is preference fit, not a prediction.</p>
                <p>Scoring runs in your browser. Address searches go to NYC Planning’s GeoSearch. Shared links include your answers.</p>
                <a href="/suitability">See every layer on the map ↗</a></details>
            </div>
          )}

          {screen.kind === 'q' && (() => {
            const q = QS[screen.i], sel = s.ans[q.id] ?? [];
            return (
              <div className="q">
                <div className="qhead"><button className="back" onClick={() => back(screen.i)}>← Back</button><span>{q.topic}</span><span>{String(screen.i + 1).padStart(2, '0')} / {QS.length}</span></div>
                <h2>{q.title}</h2>{q.sub && <p className="sub">{q.sub}</p>}
                {q.id === 'work' && <Modes bus={s.bus} set={setBus} busy={routing} />}
                {q.id === 'work' && (
                  <div className="love work-addr">
                    <label htmlFor="work">{s.work && sel[0] === WORK_CUSTOM ? `Going to ${s.work.name}` : 'The address you go to'}</label>
                    <input id="work" type="search" placeholder="e.g. 1 Police Plaza, or a hospital, a campus…" value={workQ} onChange={e => setWorkQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && workHits[0]) chooseAddress(screen.i, workHits[0]); }} />
                    {workHits.length > 0 && <ul>{workHits.map(h => <li key={h.label}><button onClick={() => chooseAddress(screen.i, h)}>{h.label}</button></li>)}</ul>}
                    <span className="or">or pick a hub</span>
                  </div>
                )}
                <div className={`choices${q.compact ? ' compact' : ''}`}>
                  {q.choices.map((c, k) => c.hidden ? null : (
                    <button key={k} className={`tile${sel.includes(k) ? ' on' : ''}`} aria-pressed={sel.includes(k)} onClick={() => choose(screen.i, k)}
                      style={{ '--tone': c.set.length ? TONE[c.set[0][0]] ?? '#6e788c' : '#6e788c' } as React.CSSProperties}>
                      {q.compact ? <span className="glyph" dangerouslySetInnerHTML={{ __html: c.glyph ?? String(k + 1) }} /> : <span className="key" aria-hidden="true">{k + 1}</span>}
                      <span className="txt">{c.t}</span><span className="indicator" aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <div className="qfoot"><button className="skip" onClick={() => skip(screen.i)}>Skip question →</button>
                  {q.multi && <button className="next" disabled={!sel.length} onClick={() => advance(screen.i)}>Continue →</button>}</div>
              </div>
            );
          })()}

          {screen.kind === 'deal' && (
            <div className="q">
              <div className="qhead"><button className="back" onClick={() => go({ kind: 'q', i: QS.length - 1 }, -1)}>← Back</button><span>Last one</span><span /></div>
              <h2>What matters most?</h2><p className="sub">We’ll count it double. Everything else still counts.</p>
              <div className="deals">
                {QS.filter(q => (s.ans[q.id] ?? []).some(k => q.choices[k].set.length)).map(q => {
                  const words = s.ans[q.id].map(k => q.choices[k].say).filter(Boolean).join(' and ');
                  return <button key={q.id} className="deal" onClick={() => reveal({ ...s, deal: q.id })}>
                    <span className="ico">{String(QS.indexOf(q) + 1).padStart(2, '0')}</span><span><small>{q.topic}</small>{words.charAt(0).toUpperCase() + words.slice(1)}</span></button>;
                })}
              </div>
              <div className="qfoot"><button className="skip" onClick={() => reveal({ ...s, deal: null })}>Keep them all equal</button></div>
            </div>
          )}

          {screen.kind === 'results' && result && data && (
            <div className="results">
              <div className="micro"><i /> Your New York <span>{Math.round(result.fitAcres / 640 * 10) / 10} sq mi fit 85%+</span></div>
              <div className="res-head"><small>{arche.pre}</small><h1>{arche.title}</h1>{arche.line && <p className="summary">{arche.line}</p>}</div>
              {result.top.length === 0 && <p className="summary">No neighborhood fits yet. Try loosening an answer.</p>}
              {(() => {
                let avoid: Set<Field> | undefined;
                const cards = [...result.top, ...(result.wild ? [result.wild] : [])];
                return cards.map((p, k) => {
                  const kind = k === 0 ? 'top' : p === result.wild ? 'wild' : 'small';
                  const r = reasons(data, result.ps, p.rows, kind === 'top' ? undefined : avoid);
                  if (kind === 'top') avoid = new Set(r.themes.slice(0, 2));
                  const pct = Math.round(p.score * 100);
                  return (
                    <article key={p.nta} data-k={k} className={`card ${kind}${hot === k ? ' hot' : ''}`} style={{ animationDelay: `${0.07 * k}s` }}
                      onMouseEnter={() => !PHONE.matches && setHot(k)} onClick={() => setHot(k)}>
                      {kind === 'top' && <Elevation d={data} rows={p.rows} seed={p.nta + 7} />}
                      <div className="bd">
                        <div className="rk"><span>{kind === 'top' ? 'Your best match' : kind === 'wild' ? `Wildcard · ${p.boro}` : `No. ${k + 1}`}</span><span className="pct">{pct}%{kind === 'top' ? ' match' : ''}</span></div>
                        <h3>{p.name}</h3>
                        <div className="where">{p.boro} · {Math.max(1, Math.round(p.fit * 100))}% of its blocks fit 85%+</div>
                        <ul>{(kind === 'top' ? r.why : r.why.slice(0, 2)).map(x => <li key={x}>{x}</li>)}</ul>
                        {r.catch && (kind !== 'small') && <p className="catch"><b>The catch</b>{r.catch}</p>}
                      </div>
                    </article>
                  );
                });
              })()}
              {s.work && (s.ans.work ?? []).length > 0 && <><div className="sect">Commute to {s.work.name} by</div><Modes bus={s.bus} set={setBus} busy={routing} /></>}
              <div className="sect">Nudge the results</div>
              <div className="nudges">{NUDGES.map(n => <button key={n.k} className={`nudge${s.nudges.some(x => x.k === n.k) ? ' on' : ''}`} onClick={() => nudge(n.k)}>{n.label}</button>)}</div>
              <div className="actions">
                <button className="btn dark" onClick={share}>Copy link</button>
                <button className="btn" onClick={restart}>Start over</button>
                <a className="btn" href="/suitability">Explore the layers</a>
              </div>
              <p className="note">Scores compare blocks with your answers, using datamap’s parcel layers (MapPLUTO, NYC Open Data, MTA schedules, Landsat, NYCCAS, 311, OpenStreetMap) and Census ACS 2020–24 for rent and neighbors. Rents are what residents pay, not asking rents. School zones change and many families use choice. Walk the block before you sign anything.</p>
            </div>
          )}
        </div>
      </aside>
      <main className="find-map">
        <div ref={mapEl} className="map" />
        <div className="map-key"><span>Lower fit</span><i /><b>Best fit</b></div>
        {caption && screen.kind === 'intro' && <div className="caption" key={caption}><small>The city for</small>{caption}</div>}
        {chip && screen.kind !== 'results' && screen.kind !== 'intro' && (
          <div className="chip">Best fit · <b key={chip.name} className="tick">{chip.name}</b> · {chip.pct}%<span className="area">{chip.area}</span></div>
        )}
        {screen.kind === 'q' && !chip && <div className="chip soft">Sample map · answer to personalize</div>}
      </main>
      {veil && <div className="veil" role="status"><div><div className="veil-k">Reading New York</div><div className="veil-n">{data?.n.toLocaleString('en-US')}</div><div className="veil-s">residential blocks</div></div></div>}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** Subway / subway + bus switch. */
function Modes({ bus, set, busy }: { bus: boolean; set: (b: boolean) => void; busy: boolean }) {
  return (
    <div className={`modes${busy ? ' busy' : ''}`} role="group" aria-label="Count these for the commute">
      <button className={!bus ? 'on' : ''} aria-pressed={!bus} onClick={() => set(false)}>Subway</button>
      <button className={bus ? 'on' : ''} aria-pressed={bus} onClick={() => set(true)}>Subway + bus</button>
      {busy && <span className="modes-busy" role="status">Working out trips…</span>}
    </div>
  );
}

/** Intro mark: a skyline drawn in the match spectrum. */
function Skyline() {
  const bars: string[] = []; let x = 0;
  const rnd = rng(11);
  while (x < 320) {
    const w = 8 + rnd() * 16, h = 14 + Math.pow(rnd(), 2.2) * 92 * (1 - Math.abs(x - 150) / 260);
    bars.push(`<rect x="${x.toFixed(1)}" y="${(118 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="white" stroke="url(#sk)" stroke-width="1.2"/>`);
    x += w + 1.5;
  }
  return <svg className="skyline" viewBox="0 0 320 120" preserveAspectRatio="none" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: `<defs><linearGradient id="sk"><stop stop-color="#ff762a"/><stop offset=".33" stop-color="#ff3062"/><stop offset=".64" stop-color="#a322fa"/><stop offset="1" stop-color="#315aff"/></linearGradient></defs>${bars.join('')}<line x1="0" x2="320" y1="118.5" y2="118.5" stroke="#101525"/>` }} />;
}
