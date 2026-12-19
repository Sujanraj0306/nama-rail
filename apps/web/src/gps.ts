/**
 * The phone's GPS for offline tracking. Real fixes come from watchPosition; on a dev machine `?simulateGps=1` replays
 * fixes along the trip's own route through the same callback (never on the live host).
 */
import { useEffect, useRef, useState } from 'react';
import { placeAtProgress, type Stop } from '@nama/engine';

export interface GpsFix { lat: number; lon: number; at: number; speedKmh?: number; accuracyM?: number; simulated?: boolean }
/** good: use it. weak: accuracy worse than 500 m (inside a coach). stale: no fix for 2 min. none: no fix yet. */
export type GpsQuality = 'good' | 'weak' | 'stale' | 'none';
export type GpsError = 'denied' | 'unavailable' | 'unsupported';

export const WEAK_ACCURACY_M = 500;
export const STALE_FIX_MS = 2 * 60_000;
/** One simulated fix every 1.5 s, at this speed unless `&simSpeed=<km/h>` says otherwise. */
export const SIM_EVERY_MS = 1500;
export const SIM_KMH = 90;

export function gpsQuality(fix: GpsFix | null | undefined, realNow: number): GpsQuality {
  if (!fix) return 'none';
  if (realNow - fix.at > STALE_FIX_MS) return 'stale';
  if (fix.accuracyM !== undefined && fix.accuracyM > WEAK_ACCURACY_M) return 'weak';
  return 'good';
}

/** A browser position as a fix. The fix's own time unless the clock behind it is off by more than 10 min. */
export function fixFromPosition(p: { coords: { latitude: number; longitude: number; speed: number | null; accuracy: number }; timestamp: number }, realNow: number): GpsFix {
  const ts = Number(p.timestamp);
  const at = Number.isFinite(ts) && Math.abs(realNow - ts) < 10 * 60_000 ? Math.min(ts, realNow) : realNow;
  return {
    lat: p.coords.latitude, lon: p.coords.longitude, at,
    speedKmh: p.coords.speed != null && Number.isFinite(p.coords.speed) ? p.coords.speed * 3.6 : undefined,
    accuracyM: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : undefined,
  };
}

/** The GPS replay is for development only: localhost, 127.0.0.1 or *.localhost, with ?simulateGps=1. */
export function simAllowed(hostname: string, search: string): boolean {
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
  return local && new URLSearchParams(search).get('simulateGps') === '1';
}

/** Where the replay is after `elapsedMs`: from `startProgress` along the route at `kmh`. */
export function simulatedFix(stops: Stop[], startProgress: number, elapsedMs: number, kmh: number, realNow: number): GpsFix | null {
  const start = placeAtProgress(stops, startProgress);
  if (!start || !start.totalKm) return null;
  const km = start.progressKm + (kmh * elapsedMs) / 3_600_000;
  const p = placeAtProgress(stops, km / start.totalKm)!;
  return { lat: p.lat, lon: p.lon, at: realNow, speedKmh: p.progress >= 1 ? 0 : kmh, accuracyM: 15, simulated: true };
}

export interface SimStart { stops: Stop[]; progress: number }

/** Test mode `&simKmLeft=<km>`: start the replay this far before the end of the leg (to see "your station is coming"). */
export function simStartAt(s: SimStart, kmLeft?: number): SimStart {
  if (!kmLeft || !(kmLeft > 0)) return s;
  const total = placeAtProgress(s.stops, 0)?.totalKm ?? 0;
  return total ? { ...s, progress: Math.max(0, (total - kmLeft) / total) } : s;
}

/**
 * GPS while the page is open (works with no network). With the replay on, `simStart()` gives the route and where to
 * begin (asked again until it has one); each replayed fix goes through the same `onFix` as a real one.
 */
export function useGps(enabled: boolean, simStart?: () => SimStart | null): { fix: GpsFix | null; error?: GpsError; simulated: boolean } {
  const [fix, setFix] = useState<GpsFix | null>(null);
  const [error, setError] = useState<GpsError>();
  const startRef = useRef(simStart);
  startRef.current = simStart;
  const sim = enabled && typeof location !== 'undefined' && simAllowed(location.hostname, location.search);
  useEffect(() => {
    if (!enabled) return;
    const onFix = (f: GpsFix) => { setFix(f); setError(undefined); };
    if (sim) {
      const q = new URLSearchParams(location.search);
      const kmh = Number(q.get('simSpeed')) || SIM_KMH, kmLeft = Number(q.get('simKmLeft')) || undefined;
      let start: (SimStart & { t0: number }) | null = null;
      const id = setInterval(() => {
        if (!start) { const s = startRef.current?.(); if (!s) return; start = { ...simStartAt(s, kmLeft), t0: Date.now() }; }
        const f = simulatedFix(start.stops, start.progress, Date.now() - start.t0, kmh, Date.now());
        if (f) onFix(f);
      }, SIM_EVERY_MS);
      return () => clearInterval(id);
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) { setError('unsupported'); return; }
    // maximumAge 5 s: a cached position from a minute ago would hold the marker back
    const id = navigator.geolocation.watchPosition(
      (p) => onFix(fixFromPosition(p, Date.now())),
      (e) => { if (e.code === 1) setError('denied'); else if (e.code === 2) setError('unavailable'); }, // 3 = timeout: the 2-minute rule covers it
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled, sim]);
  return { fix, error, simulated: sim };
}
