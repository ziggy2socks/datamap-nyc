"""Builds live.bin: the last 2 days plus the full ECMWF forecast, every 6 hours. Exits non-zero, leaving the old file alone, if anything is wrong."""
import datetime as dt, json, struct, os, sys, urllib.error, numpy as np
from concurrent.futures import ThreadPoolExecutor
import ecmwf, pack
from ecmwf import get
H=dt.timedelta(hours=1); now=dt.datetime.now(dt.timezone.utc); six=now.replace(minute=0,second=0,microsecond=0); six-=H*(six.hour%6)
reach=lambda r:360 if r.hour in(0,12) else 144
def ready(r):
    try: get(ecmwf.url(ecmwf.BASES[0],r.date(),r.hour,reach(r))+'.index'); return True
    except urllib.error.HTTPError: return False
runs=[r for r in (six-H*6*k for k in range(14)) if ready(r)]
if not runs or now-runs[0]>36*H: sys.exit(f'no fresh ECMWF run (newest {runs[:1]})')
start=six-48*H; long=max((r for r in runs if r.hour in(0,12)),default=None) or sys.exit('no long run'); end=max(runs[0]+H*reach(runs[0]),long+360*H)
times=[start+H*6*k for k in range(int((end-start)/H)//6+1)]
def source(v):
    r=next((r for r in runs if r<=v and (v-r)/H<=reach(r)),None); assert r,f'no run covers {v}'; return r,int((v-r)/H)
src=[source(v) for v in times]
with ThreadPoolExecutor(4) as p: F=np.stack(list(p.map(lambda s:pack.encode(ecmwf.field(s[0].date(),s[0].hour,s[1])),src)))
S=pack.share(F); assert len({f.tobytes() for f in F})==len(F) and all(.01<s<.7 for s in S),'frames look wrong'
head=json.dumps({'dates':[v.strftime('%Y-%m-%dT%H') for v in times],'share':S,'run':runs[0].strftime('%Y-%m-%dT%H'),'made':now.strftime('%Y-%m-%dT%H:%MZ'),'source':'ECMWF IFS open data, CC-BY-4.0, soil 0-7 cm'}).encode()
out=pack.here/'live.bin'; tmp=out.with_suffix('.tmp'); tmp.write_bytes(struct.pack('<I',len(head))+head+pack.delta(F)); os.replace(tmp,out)
for f in ecmwf.CACHE.glob('ec*'):
    if '--clean' in sys.argv: f.unlink()
print(len(F),'frames',times[0],'to',times[-1],'| newest run',runs[0],'|',round(out.stat().st_size/1e6,2),'MB | frozen',S[0],'to',S[-1])
