"""Prints build=true/false: is there a newer ECMWF run than the one already published? Standard library only, takes seconds.
Any doubt (feed missing, unreadable) means build. A network failure at ECMWF fails the job, so it is visible."""
import datetime as dt, json, struct, sys, urllib.request, urllib.error
MODEL='https://storage.googleapis.com/ecmwf-open-data'
def published(u):
    try:
        b=urllib.request.urlopen(urllib.request.Request(u,headers={'Range':'bytes=0-16383'}),timeout=30).read(16384); n=struct.unpack('<I',b[:4])[0]
        return dt.datetime.strptime(json.loads(b[4:4+n])['run'],'%Y-%m-%dT%H').replace(tzinfo=dt.timezone.utc)
    except Exception as e: print('no usable published feed:',repr(e),file=sys.stderr); return None
def ready(r):
    last=360 if r.hour in(0,12) else 144
    u=f'{MODEL}/{r:%Y%m%d}/{r.hour:02d}z/ifs/0p25/oper/{r:%Y%m%d}{r.hour:02d}0000-{last}h-oper-fc.index'
    try: urllib.request.urlopen(urllib.request.Request(u,method='HEAD'),timeout=30); return True
    except urllib.error.HTTPError as e:
        if e.code==404: return False
        raise
now=dt.datetime.now(dt.timezone.utc).replace(minute=0,second=0,microsecond=0); six=now-dt.timedelta(hours=now.hour%6)
new=next((r for r in (six-dt.timedelta(hours=6*k) for k in range(8)) if ready(r)),None); old=published(sys.argv[1])
print(f'newest run {new}, published {old}',file=sys.stderr); print('build='+('true' if old is None or (new and new>old) else 'false'))
