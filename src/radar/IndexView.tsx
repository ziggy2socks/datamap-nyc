// IndexView — a plain, searchable ledger of NYC 311 service requests.
// Built for reading, not watching: newest first, filter by place / agency / status,
// open any row to see how the city resolved it, export what you're looking at.
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { getComplaintColor } from './complaints';
import './IndexView.css';

const API = '/api/311';
const SOCRATA = 'https://data.cityofnewyork.us/resource/erm2-nwe9';
const PAGE = 100;

const BOROUGHS = ['MANHATTAN', 'BROOKLYN', 'QUEENS', 'BRONX', 'STATEN ISLAND'];
const RANGES: { key: string; label: string; days: number }[] = [
  { key: '1d',  label: 'Latest day', days: 1 },
  { key: '7d',  label: '7 days',     days: 7 },
  { key: '30d', label: '30 days',    days: 30 },
  { key: '90d', label: '90 days',    days: 90 },
  { key: '1y',  label: '1 year',     days: 365 },
];

export interface Row {
  unique_key: string;
  created_date: string;
  closed_date?: string;
  agency?: string;
  agency_name?: string;
  complaint_type: string;
  descriptor?: string;
  location_type?: string;
  incident_address?: string;
  intersection_street_1?: string;
  intersection_street_2?: string;
  incident_zip?: string;
  borough?: string;
  status?: string;
  resolution_description?: string;
  resolution_action_updated_date?: string;
  community_board?: string;
  council_district?: string;
  police_precinct?: string;
  open_data_channel_type?: string;
  latitude?: string;
  longitude?: string;
}

export interface Filters {
  q: string;
  range: string;
  borough: string;
  status: '' | 'open' | 'closed';
  agency: string;
  type: string;
  district: string;
  sort: 'new' | 'old';
}

const DEFAULT_FILTERS: Filters = { q: '', range: '7d', borough: '', status: '', agency: '', type: '', district: '', sort: 'new' };

// ── Query helpers ────────────────────────────────────────────────
// Never use URLSearchParams for Socrata keys — it encodes '$'.
const enc = (s: string) => encodeURIComponent(s).replace(/'/g, '%27');
const lit = (s: string) => "'" + s.replace(/'/g, "''") + "'";

function isoDaysBefore(latestIso: string, days: number): string {
  // Ranges are anchored to the newest record (Open Data lags 1–2 days), by calendar day
  const d = new Date(latestIso.slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10) + 'T00:00:00';
}

type Skip = { skipType?: boolean; skipAgency?: boolean; skipStatus?: boolean };

function buildWhere(f: Filters, latest: string, opts: Skip = {}): string {
  const days = RANGES.find(r => r.key === f.range)?.days ?? 7;
  const parts = ['created_date>=' + lit(isoDaysBefore(latest, days))];
  if (f.borough)  parts.push('borough=' + lit(f.borough));
  if (f.district) parts.push('council_district=' + lit(f.district.padStart(2, '0')));
  if (f.agency && !opts.skipAgency) parts.push('agency=' + lit(f.agency));
  if (f.type && !opts.skipType)     parts.push('complaint_type=' + lit(f.type));
  if (!opts.skipStatus) {
    if (f.status === 'closed') parts.push("status='Closed'");
    if (f.status === 'open')   parts.push("status!='Closed'");
  }
  return parts.join(' AND ');
}

function qsFor(f: Filters, latest: string, extra: string, opts?: Skip): string {
  let qs = '$where=' + enc(buildWhere(f, latest, opts));
  if (f.q.trim()) qs += '&$q=' + enc(f.q.trim());
  return qs + (extra ? '&' + extra : '');
}

async function soql<T>(qs: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(API + '?' + qs, { cache: 'no-store', signal });
  if (!res.ok) throw new Error('311 API ' + res.status);
  return res.json();
}

// ── URL state (shareable links) ──────────────────────────────────
function readUrlFilters(): Filters {
  const p = new URLSearchParams(window.location.search);
  const f = { ...DEFAULT_FILTERS };
  (Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]).forEach(k => {
    const v = p.get(k);
    if (v != null) (f as unknown as Record<string, string>)[k] = v;
  });
  return f;
}
function writeUrlFilters(f: Filters) {
  const p = new URLSearchParams(window.location.search);
  (Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]).forEach(k => {
    if (f[k] && f[k] !== DEFAULT_FILTERS[k]) p.set(k, f[k]); else p.delete(k);
  });
  p.set('view', 'index');
  history.replaceState(null, '', window.location.pathname + '?' + p.toString());
}

// ── Formatting (timestamps are NYC local, floating) ──────────────
const fmtDate = (iso?: string) => iso
  ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
const fmtTime = (iso?: string) => iso
  ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
const fmtFull = (iso?: string) => iso
  ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const titleCase = (s?: string) => (s ?? '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

function duration(fromIso: string, toIso?: string): string {
  const a = new Date(fromIso).getTime();
  const b = toIso ? new Date(toIso).getTime() : NaN;
  if (!isFinite(b) || b < a) return '';
  const h = (b - a) / 3_600_000;
  if (h < 1) return Math.max(1, Math.round(h * 60)) + 'm';
  if (h < 48) return Math.round(h) + 'h';
  return Math.round(h / 24) + 'd';
}

function place(r: Row): string {
  if (r.incident_address) return titleCase(r.incident_address);
  if (r.intersection_street_1 && r.intersection_street_2)
    return titleCase(r.intersection_street_1) + ' & ' + titleCase(r.intersection_street_2);
  return titleCase(r.intersection_street_1) || 'No address listed';
}

// ── Component ────────────────────────────────────────────────────
interface Props {
  /** complaint_type chosen in the sidebar (empty = all) */
  sidebarType: string;
  onTypeChange: (t: string) => void;
}

interface Facet { key: string; n: number }

export function IndexView({ sidebarType, onTypeChange }: Props) {
  const [filters, setFilters] = useState<Filters>(() => {
    const f = readUrlFilters();
    return sidebarType ? { ...f, type: sidebarType } : f;
  });
  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [latest, setLatest] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [statusFacet, setStatusFacet] = useState<Facet[]>([]);
  const [typeFacet, setTypeFacet] = useState<Facet[]>([]);
  const [agencyFacet, setAgencyFacet] = useState<Facet[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const set = useCallback((patch: Partial<Filters>) => {
    setFilters(f => ({ ...f, ...patch }));
    if (patch.q !== undefined) setSearchDraft(patch.q);
    setOpenKey(null);
  }, []);

  // Sidebar chip → filter
  useEffect(() => {
    setFilters(f => (f.type === sidebarType ? f : { ...f, type: sidebarType }));
  }, [sidebarType]);
  // Filter → sidebar chip + URL
  useEffect(() => {
    if (filters.type !== sidebarType) onTypeChange(filters.type);
    writeUrlFilters(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters(f => (f.q === searchDraft ? f : { ...f, q: searchDraft }));
    }, 450);
    return () => clearTimeout(t);
  }, [searchDraft]);

  // Newest record in the dataset
  useEffect(() => {
    soql<{ max_created_date: string }[]>('$select=max(created_date)')
      .then(r => setLatest(r[0]?.max_created_date ?? new Date().toISOString().slice(0, 19)))
      .catch(() => setLatest(new Date().toISOString().slice(0, 19)));
  }, []);

  // Main query + facets
  useEffect(() => {
    if (!latest) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const order = '$order=created_date+' + (filters.sort === 'new' ? 'DESC' : 'ASC');
    setLoading(true);
    setError(null);
    setTotal(null);
    setStatusFacet([]);

    soql<Row[]>(qsFor(filters, latest, order + '&$limit=' + PAGE), ac.signal)
      .then(r => { setRows(r); setLoading(false); })
      .catch(e => {
        if (e.name === 'AbortError') return;
        setRows([]);
        setError('Couldn’t reach NYC Open Data. Try again in a moment.');
        setLoading(false);
      });

    // Facets are progressive — table renders first, numbers fill in
    soql<{ status?: string; n: string }[]>(
      qsFor(filters, latest, '$select=status,count(*)+AS+n&$group=status', { skipStatus: true }), ac.signal)
      .then(r => {
        const all = r.map(x => ({ key: x.status ?? 'Unspecified', n: +x.n })).sort((a, b) => b.n - a.n);
        setStatusFacet(all);
        const closed = all.find(x => x.key === 'Closed')?.n ?? 0;
        const sum = all.reduce((s, x) => s + x.n, 0);
        setTotal(filters.status === 'closed' ? closed : filters.status === 'open' ? sum - closed : sum);
      }).catch(() => { /* ignore */ });

    soql<{ complaint_type: string; n: string }[]>(
      qsFor(filters, latest, '$select=complaint_type,count(*)+AS+n&$group=complaint_type&$order=n+DESC&$limit=8', { skipType: true }), ac.signal)
      .then(r => setTypeFacet(r.map(x => ({ key: x.complaint_type, n: +x.n }))))
      .catch(() => { /* ignore */ });

    soql<{ agency: string; n: string }[]>(
      qsFor(filters, latest, '$select=agency,count(*)+AS+n&$group=agency&$order=n+DESC&$limit=25', { skipAgency: true }), ac.signal)
      .then(r => setAgencyFacet(r.filter(x => x.agency).map(x => ({ key: x.agency, n: +x.n }))))
      .catch(() => { /* ignore */ });

    return () => ac.abort();
  }, [filters, latest]);

  const loadMore = async () => {
    if (!latest) return;
    setLoadingMore(true);
    try {
      const order = '$order=created_date+' + (filters.sort === 'new' ? 'DESC' : 'ASC');
      const more = await soql<Row[]>(qsFor(filters, latest, order + '&$limit=' + PAGE + '&$offset=' + rows.length));
      setRows(prev => [...prev, ...more]);
    } catch { /* ignore */ }
    finally { setLoadingMore(false); }
  };

  const csvUrl = useMemo(() => latest
    ? SOCRATA + '.csv?' + qsFor(filters, latest, '$order=created_date+DESC&$limit=50000')
    : '', [filters, latest]);

  const closedN = statusFacet.find(s => s.key === 'Closed')?.n ?? 0;
  const statusSum = statusFacet.reduce((s, x) => s + x.n, 0);
  const closedPct = statusSum ? Math.round((closedN / statusSum) * 100) : null;
  const typeMax = typeFacet[0]?.n ?? 1;
  const activeCount = (['q', 'borough', 'status', 'agency', 'type', 'district'] as const).filter(k => filters[k]).length;
  const rangeLabel = RANGES.find(r => r.key === filters.range)?.label.toLowerCase();

  return (
    <div className="ix">
      <div className="ix-toolbar">
        <div className="ix-search">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
            <circle cx="6" cy="6" r="4.5" stroke="currentColor" strokeWidth="1.3" />
            <line x1="9.5" y1="9.5" x2="13" y2="13" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            placeholder="Search an address, street, complaint, or resolution…"
            value={searchDraft}
            onChange={e => setSearchDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') set({ q: searchDraft }); }}
            aria-label="Search 311 requests"
          />
        </div>
        <div className="ix-filters">
          <div className="ix-seg" role="group" aria-label="Date range">
            {RANGES.map(r => (
              <button key={r.key} className={filters.range === r.key ? 'on' : ''} onClick={() => set({ range: r.key })}>{r.label}</button>
            ))}
          </div>
          <select value={filters.borough} onChange={e => set({ borough: e.target.value })} aria-label="Borough">
            <option value="">All boroughs</option>
            {BOROUGHS.map(b => <option key={b} value={b}>{titleCase(b)}</option>)}
          </select>
          <select value={filters.district} onChange={e => set({ district: e.target.value })} aria-label="Council district">
            <option value="">All council districts</option>
            {Array.from({ length: 51 }, (_, i) => String(i + 1)).map(d => <option key={d} value={d}>Council District {d}</option>)}
          </select>
          <select value={filters.agency} onChange={e => set({ agency: e.target.value })} aria-label="Agency">
            <option value="">All agencies</option>
            {filters.agency && !agencyFacet.some(a => a.key === filters.agency) && <option value={filters.agency}>{filters.agency}</option>}
            {agencyFacet.map(a => <option key={a.key} value={a.key}>{a.key} · {a.n.toLocaleString()}</option>)}
          </select>
          <div className="ix-seg" role="group" aria-label="Status">
            <button className={filters.status === '' ? 'on' : ''} onClick={() => set({ status: '' })}>All</button>
            <button className={filters.status === 'open' ? 'on' : ''} onClick={() => set({ status: 'open' })}>Open</button>
            <button className={filters.status === 'closed' ? 'on' : ''} onClick={() => set({ status: 'closed' })}>Closed</button>
          </div>
          {activeCount > 0 && (
            <button className="ix-clear" onClick={() => set({ ...DEFAULT_FILTERS, range: filters.range, sort: filters.sort })}>
              Clear {activeCount} filter{activeCount > 1 ? 's' : ''}
            </button>
          )}
        </div>
      </div>

      <div className="ix-summary">
        <div className="ix-stat">
          <div className="ix-stat-n">{total == null ? '…' : total.toLocaleString()}</div>
          <div className="ix-stat-l">requests · {rangeLabel}{latest && <> through {fmtDate(latest)}</>}</div>
        </div>
        <div className="ix-stat">
          <div className="ix-stat-n">{closedPct == null ? '…' : closedPct + '%'}</div>
          <div className="ix-stat-l">closed{statusSum ? ' · ' + (statusSum - closedN).toLocaleString() + ' still open' : ''}</div>
        </div>
        <div className="ix-types">
          <div className="ix-stat-l">Most reported{filters.type ? '' : ' — click to filter'}</div>
          <div className="ix-type-bars">
            {typeFacet.slice(0, 6).map(t => (
              <button key={t.key}
                className={'ix-type-bar' + (filters.type === t.key ? ' on' : '') + (filters.type && filters.type !== t.key ? ' dim' : '')}
                onClick={() => set({ type: filters.type === t.key ? '' : t.key })}
                title={t.key + ': ' + t.n.toLocaleString()}>
                <span className="ix-type-fill" style={{ width: (t.n / typeMax) * 100 + '%', background: getComplaintColor(t.key) }} />
                <span className="ix-type-name">{t.key}</span>
                <span className="ix-type-n">{t.n.toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="ix-table-wrap">
        <table className="ix-table">
          <thead>
            <tr>
              <th className="c-when">
                <button className="ix-sort" onClick={() => set({ sort: filters.sort === 'new' ? 'old' : 'new' })}>
                  Reported {filters.sort === 'new' ? '↓' : '↑'}
                </button>
              </th>
              <th className="c-what">Complaint</th>
              <th className="c-where">Location</th>
              <th className="c-agency">Agency</th>
              <th className="c-status">Status</th>
            </tr>
          </thead>
          <tbody className={loading ? 'stale' : ''}>
            {rows.map(r => {
              const open = openKey === r.unique_key;
              const closed = r.status === 'Closed';
              const took = closed && r.closed_date ? duration(r.created_date, r.closed_date) : '';
              return (
                <RowView key={r.unique_key} r={r} open={open} closed={closed} took={took}
                  onToggle={() => setOpenKey(open ? null : r.unique_key)}
                  onFilter={set} />
              );
            })}
          </tbody>
        </table>

        {loading && rows.length === 0 && <div className="ix-note">Loading requests…</div>}
        {error && <div className="ix-note ix-note--err">{error}</div>}
        {!loading && !error && rows.length === 0 && (
          <div className="ix-note">No requests match. Try a longer date range or fewer filters.</div>
        )}
        {!loading && rows.length > 0 && (
          <div className="ix-foot">
            <span>Showing {rows.length.toLocaleString()}{total != null ? ' of ' + total.toLocaleString() : ''}</span>
            {(total == null || rows.length < total) && rows.length % PAGE === 0 && (
              <button className="ix-more" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : 'Load ' + PAGE + ' more'}
              </button>
            )}
            {csvUrl && <a className="ix-csv" href={csvUrl} target="_blank" rel="noreferrer">Download CSV{total != null && total > 50000 ? ' (first 50k)' : ''}</a>}
            <span className="ix-src">Source: NYC Open Data, 311 Service Requests</span>
          </div>
        )}
      </div>
    </div>
  );
}

function RowView({ r, open, closed, took, onToggle, onFilter }: {
  r: Row; open: boolean; closed: boolean; took: string;
  onToggle: () => void; onFilter: (p: Partial<Filters>) => void;
}) {
  const color = getComplaintColor(r.complaint_type);
  const mapUrl = r.latitude && r.longitude
    ? 'https://www.google.com/maps/search/?api=1&query=' + r.latitude + ',' + r.longitude
    : r.incident_address ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(r.incident_address + ', ' + (r.borough ?? '') + ', NY') : '';
  return (
    <>
      <tr className={'ix-row' + (open ? ' open' : '')} onClick={onToggle} tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}>
        <td className="c-when">
          <div>{fmtDate(r.created_date)}</div>
          <div className="ix-sub">{fmtTime(r.created_date)}</div>
        </td>
        <td className="c-what">
          <div className="ix-type"><span className="ix-dot" style={{ background: color }} />{r.complaint_type}</div>
          {r.descriptor && r.descriptor !== 'N/A' && <div className="ix-sub">{r.descriptor}</div>}
        </td>
        <td className="c-where">
          <div>{place(r)}</div>
          <div className="ix-sub">{[r.borough === 'Unspecified' ? '' : titleCase(r.borough), r.incident_zip].filter(Boolean).join(' · ')}</div>
        </td>
        <td className="c-agency" title={r.agency_name}>{r.agency}</td>
        <td className="c-status">
          <span className={'ix-pill ' + (closed ? 'closed' : 'open')}>{r.status ?? '—'}</span>
          {took && <div className="ix-sub">in {took}</div>}
        </td>
      </tr>
      {open && (
        <tr className="ix-detail">
          <td colSpan={5}>
            <div className="ix-detail-grid">
              <div className="ix-res">
                <div className="ix-k">How the city responded</div>
                <p>{r.resolution_description || (closed ? 'Closed with no resolution note.' : 'No resolution yet — this request is still open.')}</p>
                {r.resolution_action_updated_date && <div className="ix-sub">Updated {fmtFull(r.resolution_action_updated_date)}</div>}
              </div>
              <dl className="ix-facts">
                <dt>Reported</dt><dd>{fmtFull(r.created_date)}{r.open_data_channel_type ? ' · via ' + titleCase(r.open_data_channel_type) : ''}</dd>
                <dt>Closed</dt><dd>{r.closed_date ? fmtFull(r.closed_date) + (took ? ' (' + took + ')' : '') : '—'}</dd>
                <dt>Agency</dt><dd><button className="ix-link" onClick={() => onFilter({ agency: r.agency ?? '' })}>{r.agency_name || r.agency}</button></dd>
                {r.location_type && <><dt>Location type</dt><dd>{r.location_type}</dd></>}
                {r.community_board && !/unspecified/i.test(r.community_board) && <><dt>Community board</dt><dd>{titleCase(r.community_board)}</dd></>}
                {r.council_district && <><dt>Council district</dt><dd><button className="ix-link" onClick={() => onFilter({ district: String(+r.council_district!) })}>District {+r.council_district}</button></dd></>}
                {r.police_precinct && r.police_precinct !== 'Unspecified' && <><dt>Precinct</dt><dd>{r.police_precinct.replace('Precinct ', '')}</dd></>}
                <dt>Request #</dt><dd className="ix-mono">{r.unique_key}</dd>
              </dl>
              <div className="ix-actions">
                {r.incident_address && <button className="ix-link" onClick={() => onFilter({ q: r.incident_address! })}>All requests at this address</button>}
                {mapUrl && <a className="ix-link" href={mapUrl} target="_blank" rel="noreferrer">Open in Maps ↗</a>}
                <a className="ix-link" href={SOCRATA + '.json?unique_key=' + r.unique_key} target="_blank" rel="noreferrer">Raw record ↗</a>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
