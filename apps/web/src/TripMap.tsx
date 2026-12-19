import type { LegView } from './api';
import { pretty } from './flow';
import { Lang, time } from './i18n';
import { tripScreenText } from './i18n-tripscreen';
import { PASSED_KM, type TrainOnTrack } from './track';

/**
 * Map tab, under the large map: every stop of each train as a vertical timeline (Figma "Map" tab). A station is
 * passed (filled) once its time (timetable + the delay the screen already shows) is past; the latest one is the
 * "Last station" (the live feed's last station when it has one). Works with no network: the times are the saved
 * timetable's. `delayFor`: the delay used for a leg (offline: the phone's estimate for the running train).
 */
export function StationTimeline({ legs, now, delayFor, lang, on }: { legs: LegView[]; now: number; delayFor: (l: LegView) => number | undefined; lang: Lang; on?: TrainOnTrack | null }) {
  const x = tripScreenText(lang);
  const withStops = legs.filter((l) => (l.stops?.length ?? 0) > 1);
  if (!withStops.length) return <p className="card slim muted small">{x.noStops}</p>;
  // one row per stop; passed from the clock, the last passed (or the feed's last station) is "Last station"
  const onLeg = on ? withStops.findIndex((l) => l.id === on.legId) : -1;
  const rows = withStops.flatMap((l, li) => {
    const d = (delayFor(l) ?? 0) * 60_000;
    return l.stops!.map((s, si) => {
      const sched = s.arr ?? s.dep ?? 0;
      // the marker's place when known: trains before its train are behind, its own stops by km along the track
      const km = li === onLeg ? on!.track.stns.find((t) => t.code === s.code)?.km : undefined;
      const byMarker = onLeg < 0 ? undefined : li < onLeg ? true : li > onLeg ? false : km !== undefined ? km <= on!.km + PASSED_KM : undefined;
      return { key: `${l.id}:${s.code}:${si}`, leg: li, legLabel: si === 0 && withStops.length > 1 ? `${x.trainN(li + 1)} · ${pretty(l.trainName, l.trainNo)}` : '', name: pretty(s.name, s.code), code: s.code, at: sched + d, passed: byMarker ?? now >= sched + d, marker: byMarker !== undefined, feedLast: l.lastStn?.code === s.code };
    });
  });
  const feedIdx = onLeg >= 0 ? -1 : rows.map((r) => r.feedLast).lastIndexOf(true); // the marker already follows the feed
  const clockIdx = rows.map((r) => r.passed).lastIndexOf(true);
  const lastIdx = Math.max(feedIdx, clockIdx);
  return (
    <ol className="timeline" aria-label={x.stations}>
      {rows.map((r, i) => {
        const passed = i <= lastIdx;
        const label = i === lastIdx ? x.lastStation : passed ? x.passed : x.expected;
        return (
          <li key={r.key} className={`tl-row ${passed ? 'passed' : 'ahead'} ${i === lastIdx ? 'last' : ''}`} data-code={r.code} data-state={i === lastIdx ? 'last' : passed ? 'passed' : 'ahead'}>
            {r.legLabel && <small className="tl-leg over">{r.legLabel}</small>}
            <span className="tl-dot" aria-hidden="true" />
            <span className="tl-txt"><b>{r.name}</b><span className="tl-sub">{label}</span></span>
            <span className="tl-time">{r.at ? time(r.at, lang) : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}
