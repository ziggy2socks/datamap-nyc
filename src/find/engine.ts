/**
 * engine.ts — data, questions and scoring for /find, the NYC place-finder
 * quiz. After Genius Loci's /find (Dec 2026): one-tap answers become
 * preference *bands* on measured layers, every residential tax block is
 * scored against them, and the map is coloured by rank.
 *
 * Data: public/data/quiz/blocks.json.gz (scripts/build_quiz_blocks.py).
 */

export type Field =
  | 'walk' | 'transit' | 'park' | 'canopy' | 'canopy_r' | 'cool' | 'heat' | 'air' | 'quiet'
  | 'grocery' | 'flood' | 'school' | 'floors' | 'year' | 'dens' | 'rent' | 'home' | 'age' | 'degree'
  | 'commute';   // minutes to the chosen workplace, filled in the browser (commute.ts)

interface Raw {
  count: number;
  block: number[]; lat: number[]; lon: number[]; nta: number[]; acres: number[];
  ntas: [string, string][];
  fields: Record<Field, { k: number; off: number; label: string; unit: string }>;
  data: Record<Field, number[]>;
}

export interface Data {
  n: number;
  block: Float64Array; lat: Float32Array; lon: Float32Array; nta: Uint16Array; acres: Float32Array;
  ntas: { name: string; boro: string }[];
  v: Record<Field, Float32Array>;     // real units, NaN = none
  byNta: number[][];                  // block rows per NTA
}

async function fetchGz(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const u = new Uint8Array(buf, 0, 2);
  if (!(u[0] === 0x1f && u[1] === 0x8b)) return buf;      // host already inflated it
  const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(ds).arrayBuffer();
}

export async function loadData(): Promise<Data> {
  const raw: Raw = JSON.parse(new TextDecoder().decode(await fetchGz('/data/quiz/blocks.json.gz')));
  const n = raw.count;
  const v = {} as Record<Field, Float32Array>;
  v.commute = new Float32Array(n).fill(NaN);
  for (const f of Object.keys(raw.fields) as Field[]) {
    const { k, off } = raw.fields[f], codes = raw.data[f], out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = codes[i] === 255 ? NaN : codes[i] * k + off;
    v[f] = out;
  }
  const byNta: number[][] = raw.ntas.map(() => []);
  raw.nta.forEach((t, i) => byNta[t].push(i));
  return {
    n, v, byNta,
    block: Float64Array.from(raw.block),
    lat: Float32Array.from(raw.lat, x => x / 1e5),
    lon: Float32Array.from(raw.lon, x => x / 1e5),
    nta: Uint16Array.from(raw.nta),
    acres: Float32Array.from(raw.acres),
    ntas: raw.ntas.map(([name, boro]) => ({ name, boro })),
  };
}

// ── Questions ──────────────────────────────────────────────────────────────
// set: [field, low, high, weight] in real units (null = open end).

export type Band = [Field, number | null, number | null, number];
export interface Choice { t: string; say: string | null; set: Band[]; adj?: string; noun?: string; glyph?: string; dest?: [number, number]; hidden?: boolean }
export interface Question { id: string; topic: string; title: string; sub?: string; multi?: number; compact?: boolean; choices: Choice[] }

export const QS: Question[] = [
  { id: 'block', topic: 'Your block', title: 'What’s outside your front door?', sub: 'Start with the kind of street you want to come home to.', choices: [
    { t: 'Avenue energy, all day', say: 'a block that never really sleeps', adj: 'Avenue', set: [['walk', 85, null, 3], ['dens', 2.5, null, 2], ['floors', 5, null, 2]] },
    { t: 'A brownstone block with stoops', say: 'brownstones and stoops', adj: 'Brownstone', set: [['floors', 2.5, 5, 3], ['year', null, 1931, 2], ['walk', 65, null, 1]] },
    { t: 'A tree-lined side street', say: 'a leafy side street', adj: 'Tree-Lined', set: [['canopy_r', 65, null, 3], ['floors', null, 4, 1], ['quiet', 55, null, 1]] },
    { t: 'A house with a yard', say: 'a house with a yard', adj: 'Backyard', set: [['dens', null, 0.6, 3], ['floors', null, 2.5, 2]] },
    { t: 'A tower with a view', say: 'a view from way up', adj: 'High-Rise', set: [['floors', 12, null, 4]] },
  ] },
  { id: 'era', topic: 'Buildings', title: 'Which era feels like home?', sub: 'Year the buildings on the block went up (MapPLUTO).', compact: true, choices: [
    { t: 'Pre-war: moldings and radiators', say: 'pre-war buildings', glyph: '1920', set: [['year', null, 1939, 2]], noun: 'Pre-War Romantic' },
    { t: 'Mid-century: co-ops and garden apartments', say: 'mid-century co-ops', glyph: '1960', set: [['year', 1940, 1974, 2]], noun: 'Co-op Loyalist' },
    { t: 'New construction, gym downstairs', say: 'new construction', glyph: '2020', set: [['year', 2000, null, 2]], noun: 'New-Build Convert' },
    { t: 'Don’t mind', say: null, glyph: '∗', set: [] },
  ] },
  { id: 'work', topic: 'Workday', title: 'Where do you go most days?', sub: 'Type the address, or pick a hub. It’s the typical weekday-morning trip, waits and transfers included.', compact: true, choices: [
    { t: 'Midtown', say: 'an easy ride to Midtown', glyph: 'MID', dest: [-73.9840, 40.7549], set: [['commute', null, 35, 3]] },
    { t: 'Lower Manhattan', say: 'an easy ride downtown', glyph: 'FiDi', dest: [-74.0110, 40.7087], set: [['commute', null, 35, 3]] },
    { t: 'Downtown Brooklyn', say: 'an easy ride to Downtown Brooklyn', glyph: 'DTBK', dest: [-73.9903, 40.6928], set: [['commute', null, 35, 3]] },
    { t: 'Long Island City', say: 'an easy ride to LIC', glyph: 'LIC', dest: [-73.9440, 40.7475], set: [['commute', null, 35, 3]] },
    { t: 'I work from home', say: null, glyph: '⌂', set: [] },
    { t: 'An address', say: 'an easy commute', hidden: true, set: [['commute', null, 35, 3]] },
  ] },
  { id: 'train', topic: 'Subway', title: 'How close to the train?', sub: 'Weekday-morning trains per hour within a short walk, ranked across the city.', compact: true, choices: [
    { t: 'Trains every few minutes, steps away', say: 'frequent trains steps away', glyph: '2<small>min</small>', set: [['transit', 85, null, 3]], noun: 'Express Rider' },
    { t: 'A station I can walk to', say: 'a station within walking distance', glyph: '8<small>min</small>', set: [['transit', 50, null, 2]] },
    { t: 'I bike, bus or drive', say: null, glyph: '⊘', set: [] },
  ] },
  { id: 'saturday', topic: 'Weekends', multi: 2, title: 'It’s Saturday morning. Where are you?', sub: 'Pick up to two.', choices: [
    { t: 'In the park with a coffee', say: 'a big park nearby', set: [['park', 80, null, 3]], noun: 'Park Person' },
    { t: 'Out for brunch and errands on foot', say: 'errands on foot', set: [['walk', 80, null, 2], ['grocery', null, 5, 1]], noun: 'Brunch Regular' },
    { t: 'Walking under the street trees', say: 'shade from street trees', set: [['canopy_r', 75, null, 2]], noun: 'Street-Tree Devotee' },
    { t: 'At the market, then cooking', say: 'a real supermarket close by', set: [['grocery', null, 5, 2]], noun: 'Home Cook' },
    { t: 'Asleep. It’s quiet here.', say: 'quiet mornings', set: [['quiet', 75, null, 2]], noun: 'Light Sleeper' },
  ] },
  { id: 'noise', topic: 'Noise', title: 'How much street noise can you live with?', sub: 'From 311 noise complaints and distance to highways and elevated trains.', compact: true, choices: [
    { t: 'Bring on the sirens', say: null, glyph: '♫', set: [], noun: 'Night Owl' },
    { t: 'Some, if the windows close', say: 'a reasonably quiet block', glyph: '♪', set: [['quiet', 40, null, 1]] },
    { t: 'I need real quiet', say: 'real quiet', glyph: '·', set: [['quiet', 75, null, 3]], noun: 'Light Sleeper' },
  ] },
  { id: 'summer', topic: 'Summer', title: 'August in the city. What matters?', sub: 'Surface heat from Landsat, 2021–25. Air from the NYC Community Air Survey.', compact: true, choices: [
    { t: 'Shade and cooler streets', say: 'cooler summer streets', glyph: '°', set: [['cool', 60, null, 2]], noun: 'Shade Seeker' },
    { t: 'Clean air', say: 'cleaner air', glyph: 'O₂', set: [['air', 60, null, 2]] },
    { t: 'Both, please', say: 'cool, clean air', glyph: '°O₂', set: [['cool', 55, null, 2], ['air', 55, null, 2]], noun: 'Shade Seeker' },
    { t: 'I’ll survive', say: null, glyph: '☼', set: [] },
  ] },
  { id: 'water', topic: 'Water', title: 'And flood risk?', sub: 'FEMA’s 100-year floodplain today, and NYC’s projected floodplains for the 2050s and 2080s.', compact: true, choices: [
    { t: 'Keep me out of every projection', say: 'no flood risk, even by the 2080s', glyph: '↑', set: [['flood', null, 0.1, 3]] },
    { t: 'Just not in today’s floodplain', say: 'staying out of today’s floodplain', glyph: '≈', set: [['flood', null, 2.4, 2]] },
    { t: 'Near the water, risk and all', say: 'living near the water', glyph: '∿', set: [['flood', 1, null, 1]], noun: 'Waterfront Type' },
    { t: 'Not a factor', say: null, glyph: '—', set: [] },
  ] },
  { id: 'schools', topic: 'Schools', title: 'Do schools factor in?', sub: 'The zoned public elementary school’s ELA results, ranked citywide. Many families use choice and gifted programs, and one score can’t describe a school.', compact: true, choices: [
    { t: 'A lot', say: 'a strong zoned elementary', glyph: 'A', set: [['school', 75, null, 3]] },
    { t: 'Somewhat', say: 'a solid zoned elementary', glyph: 'B', set: [['school', 50, null, 1]] },
    { t: 'Not for me', say: null, glyph: '—', set: [] },
  ] },
  { id: 'rent', topic: 'Budget', title: 'What rent fits?', sub: 'Median gross rent residents pay (ACS 2020–24). It includes long-held and stabilized leases, so new listings run higher.', compact: true, choices: [
    { t: 'Under $1,600', say: 'rents under $1,600', glyph: '$', set: [['rent', null, 1600, 3]] },
    { t: '$1,600 to $2,300', say: 'rents around $2,000', glyph: '$$', set: [['rent', 1600, 2300, 2]] },
    { t: '$2,300 to $3,000', say: 'rents around $2,600', glyph: '$$$', set: [['rent', 2300, 3000, 2]] },
    { t: '$3,000 and up', say: 'higher-rent blocks', glyph: '$$$$', set: [['rent', 3000, null, 1]] },
    { t: 'Not the deciding factor', say: null, glyph: '?', set: [] },
  ] },
  { id: 'neighbors', topic: 'Neighbors', title: 'Who do you want on the stoop?', sub: 'Median age and college degrees by Census block group.', compact: true, choices: [
    { t: 'Young and restless', say: 'a young crowd', glyph: '20s', set: [['age', null, 33, 2]], noun: 'Roommate' },
    { t: 'The grad-school set', say: 'bookish neighbors', glyph: 'Aa', set: [['degree', 60, null, 2], ['age', null, 38, 1]], noun: 'Bookworm' },
    { t: 'Old-timers who know everyone', say: 'long-settled neighbors', glyph: '50+', set: [['age', 45, null, 2]], noun: 'Stoop Sitter' },
    { t: 'A real mix', say: null, glyph: '∗', set: [] },
  ] },
];

export const NOUN_ORDER = ['Waterfront Type', 'Park Person', 'Pre-War Romantic', 'Street-Tree Devotee', 'Light Sleeper', 'Bookworm', 'Brunch Regular', 'Express Rider', 'Home Cook', 'Stoop Sitter', 'Co-op Loyalist', 'New-Build Convert', 'Shade Seeker', 'Night Owl', 'Roommate'];

export const PERSONAS: [string, Record<string, number[]>][] = [
  ['a brownstone romantic', { block: [1], era: [0], saturday: [0] }],
  ['a tower person on the express train', { block: [4], train: [0], neighbors: [0] }],
  ['someone who needs a yard and quiet', { block: [3], noise: [2] }],
  ['a brunch regular on a budget', { saturday: [1], rent: [0], train: [1] }],
  ['a family who wants trees and schools', { block: [2], schools: [0], water: [0] }],
  ['someone who can’t stand the heat', { summer: [2], saturday: [2] }],
];

export const NUDGES: { k: string; label: string; f: Field; dir: -1 | 1 }[] = [
  { k: 'cheaper', label: 'Cheaper', f: 'rent', dir: -1 },
  { k: 'quieter', label: 'Quieter', f: 'quiet', dir: 1 },
  { k: 'trees', label: 'More trees', f: 'canopy_r', dir: 1 },
  { k: 'train', label: 'Closer to the train', f: 'transit', dir: 1 },
  { k: 'lively', label: 'Livelier', f: 'walk', dir: 1 },
  { k: 'park', label: 'Nearer a park', f: 'park', dir: 1 },
  { k: 'cooler', label: 'Cooler in summer', f: 'cool', dir: 1 },
  { k: 'older', label: 'Older buildings', f: 'year', dir: -1 },
];

// ── Scoring ────────────────────────────────────────────────────────────────
// Distance outside a band is measured in "spans" per field; one span outside
// the band scores zero. Same shape as Genius Loci's 64-byte span.
export const SPAN: Record<Field, number> = {
  walk: 25, transit: 25, park: 25, canopy: 10, canopy_r: 25, cool: 25, heat: 4, air: 25, quiet: 25,
  grocery: 6, flood: 1.2, school: 25, floors: 3, year: 25, dens: 1.2, rent: 600, home: 300000,
  age: 8, degree: 20, commute: 20,
};
const TIE = 0.03;   // up to 3% for being deeper inside an open-ended band

export interface Pref { f: Field; lo: number; hi: number; w: number }
export interface Work { name: string; lon: number; lat: number }
export interface State { ans: Record<string, number[]>; deal: string | null; nudges: { k: string; v: number }[]; love: { name: string; i: number } | null; work: Work | null; bus: boolean }
export const emptyState = (): State => ({ ans: {}, deal: null, nudges: [], love: null, work: null, bus: false });
export const WORK_CUSTOM = QS.find(q => q.id === 'work')!.choices.findIndex(c => c.hidden);

export function prefs(s: State, d: Data | null): Pref[] {
  const m = new Map<Field, Pref>();
  const put = (f: Field, lo: number | null, hi: number | null, w: number) => {
    const a = lo ?? -Infinity, b = hi ?? Infinity, cur = m.get(f);
    if (!cur || w > cur.w) m.set(f, { f, lo: a, hi: b, w });
    else if (w === cur.w) { cur.lo = Math.min(cur.lo, a); cur.hi = Math.max(cur.hi, b); }   // multi-select = either
  };
  if (s.love && d) {
    const i = s.love.i;
    const keys: [Field, number][] = [['floors', 2], ['year', 1], ['dens', 2], ['walk', 2], ['transit', 1], ['park', 1], ['canopy_r', 2], ['quiet', 1], ['rent', 2], ['age', 1]];
    for (const [f, w] of keys) { const x = d.v[f][i]; if (Number.isFinite(x)) put(f, x - SPAN[f] * 0.35, x + SPAN[f] * 0.35, w); }
  } else {
    for (const q of QS) for (const k of s.ans[q.id] ?? []) for (const [f, lo, hi, w] of q.choices[k].set) put(f, lo, hi, w * (s.deal === q.id ? 2 : 1));
  }
  for (const nd of s.nudges) {
    const n = NUDGES.find(x => x.k === nd.k); if (!n) continue;
    const step = SPAN[n.f] * 0.5, cur = m.get(n.f);
    if (n.dir < 0) m.set(n.f, { f: n.f, lo: Math.min(cur?.lo ?? -Infinity, nd.v - step), hi: nd.v - step, w: Math.max(cur?.w ?? 0, 3) });
    else m.set(n.f, { f: n.f, lo: nd.v + step, hi: Math.max(cur?.hi ?? Infinity, nd.v + step), w: Math.max(cur?.w ?? 0, 3) });
  }
  return [...m.values()];
}

export function closeness(p: Pref, x: number): number {
  const d = Math.max(p.lo - x, x - p.hi, 0);
  return 1 - Math.min(1, d / SPAN[p.f]);
}

/** Scores 0–1 (NaN = not ranked: more than a quarter of the weight has no data). */
export function scoreAll(d: Data, ps: Pref[], out = new Float32Array(d.n)): Float32Array {
  const W = ps.reduce((a, p) => a + p.w, 0);
  if (!W) { out.fill(NaN); return out; }
  for (let i = 0; i < d.n; i++) {
    let num = 0, den = 0, tie = 0;
    for (const p of ps) {
      const x = d.v[p.f][i]; if (!Number.isFinite(x)) continue;
      const c = closeness(p, x);
      num += p.w * c; den += p.w;
      if (c === 1 && (p.lo === -Infinity) !== (p.hi === Infinity)) {   // open-ended: deeper is a little better
        const inside = p.lo === -Infinity ? p.hi - x : x - p.lo;
        tie += p.w * Math.min(1, inside / SPAN[p.f]);
      }
    }
    out[i] = den < 0.75 * W ? NaN : (num + TIE * tie) / (den * (1 + TIE));
  }
  return out;
}

/** Rank percentile 0–1 per block (NaN stays NaN), plus the order best-first. */
export function ranks(score: Float32Array): { r: Float32Array; order: Uint32Array } {
  const idx: number[] = [];
  for (let i = 0; i < score.length; i++) if (Number.isFinite(score[i])) idx.push(i);
  idx.sort((a, b) => score[b] - score[a]);
  const r = new Float32Array(score.length).fill(NaN), n = idx.length;
  idx.forEach((i, k) => { r[i] = n > 1 ? 1 - k / (n - 1) : 1; });
  return { r, order: Uint32Array.from(idx) };
}

// ── Neighbourhood shortlist ─────────────────────────────────────────────────
export interface Pick { nta: number; name: string; boro: string; score: number; best: number; fit: number; rows: number[]; lat: number; lon: number }

export function shortlist(d: Data, score: Float32Array, count = 5): { top: Pick[]; wild: Pick | null; fitAcres: number } {
  const picks: Pick[] = [];
  let fitAcres = 0;
  for (let i = 0; i < d.n; i++) if (score[i] >= 0.85) fitAcres += d.acres[i];
  d.byNta.forEach((rows, t) => {
    const s = rows.filter(i => Number.isFinite(score[i])).sort((a, b) => score[b] - score[a]);
    if (s.length < 4) return;
    const best = s[0];
    // Neighbourhood score: the mean of its best quarter of blocks (a whole
    // pocket has to fit, not one odd block).
    const q = s.slice(0, Math.max(3, Math.ceil(s.length / 4)));
    const mean = q.reduce((a, i) => a + score[i], 0) / q.length;
    const near = s.filter(i => score[i] >= Math.max(0.85, score[best] - 0.05));
    const fit = s.filter(i => score[i] >= 0.85).length / rows.length;
    picks.push({ nta: t, name: d.ntas[t].name, boro: d.ntas[t].boro, score: mean, best, fit, rows: near.length >= 3 ? near : q, lat: d.lat[best], lon: d.lon[best] });
  });
  picks.sort((a, b) => b.score - a.score);
  const top = picks.slice(0, count);
  const boros = new Set(top.slice(0, 3).map(p => p.boro));
  const wild = picks.slice(count).find(p => !boros.has(p.boro) && p.score > 0.5) ?? null;
  return { top, wild, fitAcres };
}

export const median = (d: Data, f: Field, rows: number[]) => {
  const xs = rows.map(i => d.v[f][i]).filter(Number.isFinite).sort((a, b) => a - b);
  return xs.length ? xs[Math.floor(xs.length / 2)] : NaN;
};

// ── Words ──────────────────────────────────────────────────────────────────
const pct = (v: number) => Math.max(1, Math.min(99, Math.round(v)));   // "than 100% of the city" reads wrong
const money = (v: number) => '$' + Math.round(v).toLocaleString('en-US');
/** Where the commute goes and how, for the wording (set by FindApp). */
export const COMMUTE = { name: 'work', bus: false };

export function phrase(f: Field, v: number): string {
  switch (f) {
    case 'walk': return `More walkable than ${pct(v)}% of the city`;
    case 'transit': return `More subway service nearby than ${pct(v)}% of the city`;
    case 'park': return `Better park access than ${pct(v)}% of the city`;
    case 'canopy': case 'canopy_r': return `Leafier than ${pct(v)}% of the city`;
    case 'cool': return `Cooler in summer than ${pct(v)}% of the city`;
    case 'heat': return `Summer ground temperature around ${Math.round(v)}°F`;
    case 'air': return `Cleaner air than ${pct(v)}% of the city`;
    case 'quiet': return `Quieter than ${pct(v)}% of the city`;
    case 'grocery': return `${Math.max(1, Math.round(v))}-minute walk to a supermarket`;
    case 'flood': return v < 0.5 ? 'Outside projected floodplains through the 2080s' : v < 1.5 ? 'Inside the 2080s projected floodplain' : v < 2.5 ? 'Inside the 2050s projected floodplain' : 'In FEMA’s 100-year floodplain today';
    case 'school': return `Zoned elementary reads above ${pct(v)}% of NYC schools`;
    case 'floors': return v < 1.5 ? 'Mostly one-story buildings' : `Buildings typically ${Math.round(v)} stories`;
    case 'year': return `Mostly built around ${Math.round(v / 5) * 5}`;
    case 'dens': return v < 0.6 ? 'Houses and small buildings' : v < 2 ? 'Row houses and walk-ups' : 'Apartment buildings';
    case 'rent': return `Median rent ${money(v)}${v >= 3500 ? '+' : ''}`;
    case 'home': return `Median home value ${money(Math.round(v / 1000) * 1000)}${v >= 2e6 ? '+' : ''}`;
    case 'age': return `Median age ${Math.round(v)}`;
    case 'degree': return `${pct(v)}% of adults have a college degree`;
    case 'commute': return `${Math.round(v)} min to ${COMMUTE.name} by ${COMMUTE.bus ? 'subway or bus' : 'subway'}`;
    default: return `${Math.round(v)}`;
  }
}

// Percentile fields read as a shortfall when a place falls below what you asked.
const BELOW: Partial<Record<Field, (x: number) => string>> = {
  walk: x => `Less walkable than ${100 - pct(x)}% of the city`,
  transit: x => `Less subway service than ${100 - pct(x)}% of the city`,
  park: x => `Farther from big parks than ${100 - pct(x)}% of the city`,
  canopy_r: x => `Fewer street trees than ${100 - pct(x)}% of the city`,
  cool: x => `Hotter in summer than ${100 - pct(x)}% of the city`,
  air: x => `More polluted air than ${100 - pct(x)}% of the city`,
  quiet: x => `Louder than ${100 - pct(x)}% of the city`,
  school: x => `Zoned elementary reads below ${100 - pct(x)}% of NYC schools`,
  degree: x => `Only ${pct(x)}% of adults have a college degree`,
};
function missPhrase(p: Pref, x: number): string {
  if (x < p.lo && BELOW[p.f]) return BELOW[p.f]!(x);
  const more = x > p.hi;
  switch (p.f) {
    case 'rent': return `${phrase('rent', x)}, ${more ? 'above' : 'below'} your range`;
    case 'age': return `Median age ${Math.round(x)}: ${more ? 'older' : 'younger'} than you asked`;
    case 'floors': return `${phrase('floors', x)}: ${more ? 'taller' : 'lower'} than you asked`;
    case 'year': return `${phrase('year', x)}: ${more ? 'newer' : 'older'} than you asked`;
    case 'dens': return `${phrase('dens', x)}: ${more ? 'denser' : 'sparser'} than you asked`;
    case 'grocery': return `${Math.round(x)} minutes on foot to a supermarket`;
    case 'flood': return phrase('flood', x);
    case 'commute': return `${phrase(p.f, x)}: a longer ride than you asked`;
    default: return phrase(p.f, x);
  }
}

/** Why a place fits (wanted fields it satisfies, most distinctive first) and its catch. */
export function reasons(d: Data, ps: Pref[], rows: number[], avoid?: Set<Field>): { why: string[]; catch: string | null; themes: Field[] } {
  const got = ps.map(p => ({ p, x: median(d, p.f, rows) })).filter(o => Number.isFinite(o.x));
  const ok = got.filter(o => closeness(o.p, o.x) >= 0.9).sort((a, b) => b.p.w - a.p.w || +(avoid?.has(a.p.f) ?? 0) - +(avoid?.has(b.p.f) ?? 0));
  const seen = new Set<string>(); const why: string[] = []; const themes: Field[] = [];
  for (const o of ok) { const t = phrase(o.p.f, o.x); if (seen.has(t)) continue; seen.add(t); why.push(t); themes.push(o.p.f); if (why.length >= 3) break; }
  // Catch: the worst wanted field if it misses, else a notable downside.
  const miss = got.filter(o => closeness(o.p, o.x) < 0.85).sort((a, b) => closeness(a.p, a.x) - closeness(b.p, b.x))[0];
  let c: string | null = null;
  if (miss) c = missPhrase(miss.p, miss.x);
  else {
    const wanted = new Set(ps.map(p => p.f));
    const flags: [Field, (x: number) => boolean, (x: number) => string][] = [
      ['flood', x => x >= 1.5, x => phrase('flood', x)],
      ['quiet', x => x < 25, x => `Louder than ${100 - pct(x)}% of the city`],
      ['cool', x => x < 25, x => `Hotter in summer than ${100 - pct(x)}% of the city`],
      ['air', x => x < 25, x => `More polluted air than ${100 - pct(x)}% of the city`],
      ['transit', x => x < 20, () => 'A long walk to the subway'],
      ['grocery', x => x > 15, x => `${Math.round(x)} minutes on foot to a supermarket`],
      ['rent', x => x > 3000, x => phrase('rent', x)],
    ];
    for (const [f, bad, say] of flags) { if (wanted.has(f)) continue; const x = median(d, f, rows); if (Number.isFinite(x) && bad(x)) { c = say(x); break; } }
  }
  return { why, catch: c, themes };
}
