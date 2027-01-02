/// <reference lib="webworker" />
// Runs the timetable scan off the main thread (see transit.ts).
import { loadNet, stopTimes } from './transit';

self.onmessage = async (e: MessageEvent<{ id: number; dest: [number, number]; bus: boolean }>) => {
  const { id, dest, bus } = e.data;
  try {
    const net = await loadNet(bus);
    const t = stopTimes(net, dest, bus);
    const lonlat = net.lonlat.slice();
    (self as DedicatedWorkerGlobalScope).postMessage({ id, t, lonlat, NS: net.NS }, [t.buffer, lonlat.buffer]);
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, error: String(err) });
  }
};
