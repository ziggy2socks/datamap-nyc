"""ECMWF IFS open data (CC-BY-4.0): soil temperature level 1 (0-7 cm, same layer as ERA5-Land) on datamap's 720x360 grid."""
import numpy as np, eccodes, json, pathlib, time, urllib.request, urllib.error
BASES=['https://storage.googleapis.com/ecmwf-open-data','https://data.ecmwf.int/forecasts']; CACHE=pathlib.Path(__file__).parent/'cache'
def get(u,rng=None,tries=6):
    for k in range(tries):
        try: return urllib.request.urlopen(urllib.request.Request(u,headers={'Range':f'bytes={rng}'} if rng else {}),timeout=60).read()
        except urllib.error.HTTPError as e:
            if e.code in(403,404): raise
            err=e
        except OSError as e: err=e
        time.sleep(2**k*1.5)
    raise RuntimeError(f'gave up on {u}: {err!r}')
def url(base,day,cyc,fh):
    s='oper'
    return f'{base}/{day:%Y%m%d}/{cyc:02d}z/ifs/0p25/{s}/{day:%Y%m%d}{cyc:02d}0000-{fh}h-{s}-fc'
def field(day,cyc,fh,cache=True,base=0):
    """Celsius, 360x720, NaN where the model has no soil. Raises if anything is missing or implausible."""
    f=CACHE/f'ec{day:%Y%m%d}{cyc:02d}f{fh:03d}.grib2'
    if cache and f.exists(): raw=f.read_bytes()
    else:
        u=url(BASES[base],day,cyc,fh); R=[json.loads(l) for l in get(u+'.index').decode().splitlines()]
        r=[x for x in R if x['param']=='sot' and x.get('levelist')=='1']; assert len(r)==1,'soil layer not in index'
        a,n=r[0]['_offset'],r[0]['_length']; raw=get(u+'.grib2',f'{a}-{a+n-1}'); assert len(raw)==n and raw[:4]==b'GRIB' and raw[-4:]==b'7777','bad GRIB'
        if cache: CACHE.mkdir(exist_ok=True); f.write_bytes(raw)
    g=eccodes.codes_new_from_message(raw)
    try:
        G=lambda k:eccodes.codes_get(g,k)
        assert (G('Ni'),G('Nj'),G('latitudeOfFirstGridPointInDegrees'))==(1440,721,90); lon0=G('longitudeOfFirstGridPointInDegrees')
        eccodes.codes_set(g,'missingValue',9999); v=eccodes.codes_get_values(g).reshape(721,1440)
    finally: eccodes.codes_release(g)
    v=np.where(v>9000,np.nan,v-273.15); j=np.round((((np.arange(720)*.5-179.75)-lon0)%360)*4).astype(int)%1440
    t=v[1:720:2][:,j]; ok=t[~np.isnan(t)]; assert ok.size>50000 and -95<ok.min() and ok.max()<75,'implausible soil field'
    return t
