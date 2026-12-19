/**
 * Live tracking on the phone: the server's view while online (with the clock moving between polls), the phone's own
 * estimate from GPS and the saved trip while offline, local alerts with no repeats, and where to draw the train.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { arrivalText, type ArrivalView, type ConnectionResult } from '@nama/engine';
import type { TripView } from './api';
import { gpsQuality, type GpsFix, type GpsQuality } from './gps';
import { Dict, Lang, LEVEL_UI, time } from './i18n';
import {
  freshLocalAlerts, GpsMemory, legByClock, localAlertsFrom, localArrivals, localEvaluate, LocalAlert, offlineMarker, offlineSummary, OfflineSummary, offStateFor,
  OffState, onlineMarker, pruneMemory, pruneSeen, stepDue, TrainMarker,
} from './offline';

export interface Tracking {
  conns: ConnectionResult[]; now: number; arrivals?: ArrivalView[]; runningLegId?: string;
  marker: TrainMarker | null; summary: OfflineSummary | null; gps: GpsQuality;
  /** alerts this phone made offline (shown with the server's, never twice) */
  localAlerts: LocalAlert[];
}

const STATE = (token: string) => `nama:off:${token}`;
const SEEN = (token: string) => `nama:offseen:${token}`;
const GPSMEM = (token: string) => `nama:offgps:${token}`; // kept across reconnects: the server may have no reading of its own
const read = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { return null; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode */ } };

/** The words on the map beside the train. */
export function markerLabel(m: TrainMarker, t: Dict, lang: Lang): string {
  return m.kind === 'live' ? t.posLive(time(m.at ?? Date.now(), lang)) : m.kind === 'gps' ? t.posGps : t.posEstimate;
}

export function useTracking(p: { view: TripView | null; offline: { savedAt: number } | null; fix: GpsFix | null; token: string; lang: Lang; fetchedAt: number; family?: boolean; test?: boolean }): Tracking | null {
  const { view, offline, fix, token, lang, fetchedAt, family } = p;
  const [clock, setClock] = useState(0);
  useEffect(() => { const i = setInterval(() => setClock((x) => x + 1), 10_000); return () => clearInterval(i); }, []); // the 2-minute GPS rule and the estimate move without new fixes
  const toShow = useRef<LocalAlert[]>([]);
  // when the phone first saw each live reading (station + time): a new one shows as "Live position" for a minute
  const seen = useRef<{ key: string; at: number } | null>(null);
  const res = useMemo<Tracking | null>(() => {
    if (!view) return null;
    const realNow = Date.now();
    if (!offline) {
      const now = view.now + Math.max(0, realNow - fetchedAt) * (view.demo ? view.speed || 30 : 1); // the clock moves between polls
      const pos = view.position, key = pos ? `${pos.legId}:${pos.stnCode}:${pos.at}` : '';
      if (key && seen.current?.key !== key) seen.current = { key, at: realNow };
      // a real fix only (a test replay never moves the train online); the family link has no GPS of its own
      const gpsFix = family || p.test ? null : fix;
      const marker = onlineMarker(view, now, realNow, { seenAt: key ? seen.current?.at : undefined, fix: gpsFix, mem: family ? undefined : pruneMemory(read<GpsMemory>(GPSMEM(token)), realNow) });
      return { conns: view.connections, now, arrivals: view.arrivals, runningLegId: legByClock(view, now)?.id, marker, summary: null, gps: gpsQuality(fix, realNow), localAlerts: [] };
    }
    const st: OffState = offStateFor(read<OffState>(STATE(token)), view, offline.savedAt);
    const r = localEvaluate(view, realNow, offline.savedAt, family ? null : fix, st.mon, family ? undefined : pruneMemory(read<GpsMemory>(GPSMEM(token)), realNow));
    const ar = localArrivals(view, r, family ? null : fix, st.arr);
    if (!family) write(GPSMEM(token), r.mem);
    // the alert state moves at most once a minute (the engine's "better must hold for 2 checks" is sized for the
    // server's 1-minute tick; a GPS fix comes every second): between steps the map and the panel still move
    const step = stepDue(st, realNow);
    let fresh: LocalAlert[] = [], next: OffState = st;
    if (step) {
      const seen = pruneSeen(read<Record<string, number>>(SEEN(token)) ?? {}, realNow);
      fresh = freshLocalAlerts(localAlertsFrom(r.alerts, ar.alerts, r.now, r.source), seen, view.alerts, realNow, offline.savedAt);
      for (const a of fresh) seen[a.sig] = realNow;
      next = { savedAt: offline.savedAt, mon: r.state, arr: ar.state, alerts: [...st.alerts, ...fresh].slice(-10), stepAt: realNow };
      write(STATE(token), next); write(SEEN(token), seen);
      toShow.current.push(...fresh);
    }
    return { conns: r.result.connections, now: r.now, arrivals: ar.arrivals, runningLegId: r.runningLegId, marker: offlineMarker(r), summary: offlineSummary(view, r, family ? null : fix, ar.arrivals), gps: r.gps, localAlerts: next.alerts };
  }, [view, offline?.savedAt, fix, clock, fetchedAt, family, token]);

  // phone notifications for what the phone worked out offline: the same tags as the server's pushes, so a push that
  // arrives after reconnecting replaces the phone's own notification instead of adding a second one
  useEffect(() => {
    const list = toShow.current.splice(0);
    const base = family ? `/f/${token}` : `/t/${token}`;
    for (const a of list) {
      if (p.test) ((window as any).__namaNotified ??= []).push(a.sig); // test mode only: lets the e2e check nothing shows twice
      const n = a.kind === 'arrival' && a.arrival
        ? { title: `${a.arrival.name} · ${a.arrival.minutes} ${lang === 'hi' ? 'मिनट' : 'min'}`, body: arrivalText(a.arrival, lang), tag: `nama-${base}?arrive=${a.arrival.code}`, url: `${base}?arrive=${a.arrival.code}` }
        : { title: `Nama Rail · ${LEVEL_UI[a.to ?? 'green'][lang]}`, body: a.reason, tag: `nama-${base}`, url: base };
      navigator.serviceWorker?.ready.then((reg) => reg.showNotification(n.title, { body: n.body, tag: n.tag, icon: '/icon-192.png', data: { url: n.url } })).catch(() => {});
    }
  }, [res]);

  // back online: the server's view has the truth; the next offline spell starts again from it
  useEffect(() => { if (view && !offline) { try { localStorage.removeItem(STATE(token)); } catch { /* ignore */ } } }, [view, offline, token]);
  return res;
}
