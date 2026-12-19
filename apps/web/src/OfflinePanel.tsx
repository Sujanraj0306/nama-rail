/** Offline tracking UI, in small parts so a layout change can move them: the estimate panel, screen-on toggle, saved status. */
import { useEffect, useState, type ReactNode } from 'react';
import type { TripView } from './api';
import { pretty } from './flow';
import type { GpsError } from './gps';
import { Icon } from './Icon';
import { Dict, Lang, LEVEL_UI, mins, time } from './i18n';
import type { OfflineSummary } from './offline';
import { tilesSaved } from './tiles';
import { setWakePref, useWakeLock, wakePref } from './wakeLock';

const delayText = (d: number | undefined, t: Dict, lang: Lang) => (d === undefined ? '–' : Math.abs(d) < 1 ? t.onTimeNow : d > 0 ? t.late(mins(d, lang)) : t.early(mins(-d, lang)));
const kmText = (km: number, t: Dict) => t.km(km < 10 ? km.toFixed(1) : String(Math.round(km)));

/** Why the panel is not using the GPS right now (weak, stale, off, not on the route), or null when it is. */
export function gpsWhy(s: Pick<OfflineSummary, 'source' | 'gps' | 'offRoute' | 'demo'>, error: GpsError | undefined, t: Dict): string | null {
  if (s.source === 'gps' || s.demo) return null;
  if (error === 'denied' || error === 'unsupported') return t.gpsDenied;
  if (s.gps === 'weak') return t.gpsWeak;
  if (s.gps === 'stale') return t.gpsStale;
  if (s.offRoute) return t.gpsOffRoute;
  return s.gps === 'none' ? t.gpsNone : null;
}

/** With no network: where the train is by GPS (or the timetable), the next stop, the get-down station, delay and change. */
export function OfflinePanel({ s, t, lang, gpsError, simulated }: { s: OfflineSummary; t: Dict; lang: Lang; gpsError?: GpsError; simulated?: boolean }) {
  const why = gpsWhy(s, gpsError, t);
  const eta = (at?: number) => (at ? ` · ${t.about(time(at, lang))}` : '');
  return (
    <section className="card offpanel" aria-label={t.offTitle} data-source={s.source}>
      <div className="off-head">
        <span className={`pos-pill ${s.source}`}><Icon name={s.source === 'gps' ? 'navigation' : 'clock'} size={14} />{s.source === 'gps' ? t.posGps : t.posEstimate}</span>
        {s.source !== 'gps' && <small className="muted">{t.posEstimateSub}</small>}
      </div>
      {simulated && <p className="small muted">{t.simOn}</p>}
      {why && <p className="off-why small" role="status"><Icon name="warn" size={16} /><span>{why}</span></p>}
      <dl className="off-grid">
        {s.last && <><dt>{t.lastStation}</dt><dd>{pretty(s.last.name, s.last.code)}</dd></>}
        {s.next && <><dt>{t.nextStation}</dt><dd><b>{pretty(s.next.name, s.next.code)}</b> <span className="muted">{kmText(s.next.km, t)}{eta(s.next.etaAt)}</span></dd></>}
        {s.getDown && <><dt>{t.getDownAt}</dt><dd><b>{pretty(s.getDown.name, s.getDown.code)}</b> <span className="muted">{kmText(s.getDown.km, t)}{eta(s.getDown.etaAt)}</span></dd></>}
        <dt>{t.estDelay}</dt><dd>{delayText(s.delayMin, t, lang)}</dd>
        {s.change && <><dt>{t.changeAt(pretty(s.change.name, s.change.code))}</dt>
          <dd><span className="lv-chip" style={{ color: LEVEL_UI[s.change.level].ink, background: LEVEL_UI[s.change.level].tint }}><span className="dot" style={{ background: LEVEL_UI[s.change.level].color }} />{LEVEL_UI[s.change.level][lang]}</span></dd></>}
      </dl>
      <p className="small muted">{s.lastLive ? t.lastLive(delayText(s.lastLive.delayMin, t, lang), time(s.lastLive.at, lang)) : t.noLastLive}</p>
    </section>
  );
}

/** Keep the screen on while tracking (default on), and say plainly that a closed app or locked phone pauses tracking. */
export function WakeLockToggle({ t, tracking, children }: { t: Dict; tracking: boolean; children?: ReactNode }) {
  const [on, setOn] = useState(wakePref);
  const w = useWakeLock(tracking && on);
  return (
    <section className="card slim wake">
      {w.supported ? (
        <label className="toggle">
          <span><b>{t.keepAwake}</b>{on && w.active && <><br /><small className="muted">{t.screenOn}</small></>}</span>
          <input type="checkbox" role="switch" checked={on} aria-describedby="nama-pause-note" onChange={(e) => { setOn(e.target.checked); setWakePref(e.target.checked); }} />
        </label>
      ) : <p className="small"><Icon name="info" size={14} /> {t.wakeUnsupported}</p>}
      <p id="nama-pause-note" className="small pause-note"><Icon name="lock" size={14} /><span>{t.pauseNote}</span></p>
      {children}
    </section>
  );
}

/** What this phone has saved for the trip, so the passenger knows offline will work. */
export function OfflineReady({ view, token, t, lang }: { view: TripView; token: string; t: Dict; lang: Lang }) {
  const [tiles, setTiles] = useState(() => tilesSaved(token));
  useEffect(() => {
    const f = () => setTiles(tilesSaved(token));
    window.addEventListener('nama:tiles-saved', f);
    return () => window.removeEventListener('nama:tiles-saved', f);
  }, [token]);
  const stations = new Set(view.legs.flatMap((l) => (l.stops ?? []).map((s) => s.code))).size;
  const d = view.legs.filter((l) => l.delayMin !== undefined && l.dataAt).sort((a, b) => b.dataAt! - a.dataAt!)[0];
  const parts = [t.savedTrains(view.legs.length, stations), d ? t.savedDelay(delayText(d.delayMin, t, lang), time(d.dataAt!, lang)) : '', tiles?.ok ? t.savedMap(tiles.ok, tiles.bytes ? Math.max(1, Math.round(tiles.bytes / 1048576)) : undefined) : t.savedPlain];
  return <p className="small saved-off"><Icon name="check" size={14} /><span><b>{t.savedOffline}:</b> {parts.filter(Boolean).join(' · ')}</span></p>;
}
