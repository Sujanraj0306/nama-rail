import type { LegView } from './api';
import { Lang, time } from './i18n';
import { mapText } from './i18n-map';
import { nextStation, type TrainOnTrack } from './track';

/**
 * Under the map: the train's next stop (name, distance along the track, expected time, platform when known) and the
 * stop after it, labelled Live (a live reading) or Estimate. `eta`: the phone's own expected times offline (GPS speed).
 */
export function NextStation({ leg, on, delayMin, live, eta, lang }: {
  leg: LegView; on: TrainOnTrack; delayMin?: number; live: boolean; eta?: Record<string, number | undefined>; lang: Lang;
}) {
  const n = nextStation(leg, on.track, on.km, delayMin);
  if (!n) return null;
  const mt = mapText(lang);
  const at = eta?.[n.code] ?? n.etaAt;
  const bits = [at !== undefined ? mt.expected(time(at, lang)) : '', n.platform ? (n.platform.live ? mt.platform(n.platform.no) : mt.platformTt(n.platform.no)) : '', n.getDown ? mt.getDownHere : ''].filter(Boolean);
  return (
    <section className="card slim next-stn" data-code={n.code} data-src={live ? 'live' : 'estimate'} aria-live="polite">
      <div className="ns-top"><small className="over">{mt.nextStation}</small><span className={`ns-src ${live ? 'live' : ''}`}><span className="dot" />{live ? mt.live : mt.estimate}</span></div>
      <div className="ns-main"><b>{n.name}</b><span className="ns-km">{mt.km(n.km)}</span></div>
      {bits.length > 0 && <p className="small muted">{bits.join(' · ')}</p>}
      {n.passing && <p className="small muted">{mt.passing(n.passing.name, mt.km(n.passing.km))}</p>}
      {n.then && <p className="small ns-then">{mt.then(n.then.name)}</p>}
    </section>
  );
}
