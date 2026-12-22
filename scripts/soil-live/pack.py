import numpy as np, gzip, json, struct, pathlib, os
here=pathlib.Path(__file__).parent
SEA=np.unpackbits(np.frombuffer((here/'seamask.bin').read_bytes(),np.uint8)).reshape(360,720).astype(bool)
W=np.cos(np.radians(89.75-np.arange(360)*.5))[:,None]*(np.arange(360)<180)[:,None]
def encode(t):
    """Celsius grid -> uint8 half-degrees above -55, 255 = water, using the archive's coastline so the maps line up exactly."""
    miss=np.isnan(t)&~SEA; assert miss.sum()<.03*(~SEA).sum(),'too much land missing'
    while miss.any():
        p=np.pad(t,1,constant_values=np.nan); p[1:-1,0]=t[:,-1]; p[1:-1,-1]=t[:,0]
        s=np.stack([p[1:-1,:-2],p[1:-1,2:],p[:-2,1:-1],p[2:,1:-1]]); n=(~np.isnan(s)).sum(0); m=np.nansum(s,0)/np.maximum(n,1)
        fill=miss&(n>0); assert fill.any(); t=np.where(fill,m,t); miss=np.isnan(t)&~SEA
    return np.where(SEA,255,np.clip(np.round((np.nan_to_num(t)+55)*2),0,254)).astype(np.uint8)
def share(F): return [round(float(x),4) for x in ((~SEA&(F<110))*W).sum((1,2))/((~SEA)*W).sum()]
def delta(F):
    d=F.copy(); d[1:]=F[1:]-F[:-1]; return gzip.compress(d.tobytes(),9)
