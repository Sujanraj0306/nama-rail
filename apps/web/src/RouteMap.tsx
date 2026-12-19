import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { distKm, estimateProgress, placeAtProgress } from '@nama/engine';
import type { LegView } from './api';
import type { MarkerKind } from './offline';
import { STYLE_URL } from './tiles';
import type { MapPoint } from './trip';
import { legTrack, passedPart, pointAt, type Track } from './track';
import { mapText } from './i18n-map';
import type { Lang } from './i18n';
import { Icon } from './Icon';

export interface Pin { lat: number; lon: number; label: string; color: string; href?: string }
/**
 * Where to draw the train and the words beside it ("Live position · 9:41 pm", "Estimate", "Estimate from GPS").
 * From Live: already moved onto its leg's track (track.ts trainOnTrack) with `km` along it and the direction of travel.
 */
export interface TrainAt { lat: number; lon: number; kind: MarkerKind; label: string; legId?: string; km?: number; bearing?: number; track?: Track }

const TRAIN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 21l2-3M16 21l-2-3"/></svg>';
/** A plain background: the route line, station dots and markers need no tiles. */
const PLAIN: maplibregl.StyleSpecification = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#EAF2FD' } }] };
/** No style after this long (a hung network on the train): go plain. */
const STYLE_WAIT_MS = 10_000;
/** Following the train: at least this zoom (about 150 km across a phone), and how long the icon glides to a new place. */
export const FOLLOW_ZOOM = 8;
const GLIDE_MS = 1200;
/** A jump longer than this (another train, a first fix far away) is not animated. */
const GLIDE_MAX_KM = 150;
/** While gliding, the grey line and passed stations repaint at most this often (a fix may come every second). */
const PAINT_EVERY_MS = 250;

const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ease = (f: number) => (f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2);
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Train position along a leg from progress (0..1), else from schedule + delay (older callers). */
function trainPoint(l: LegView, now: number, progress?: number): [number, number] | null {
  if (!l.stops || l.stops.length < 2) return null;
  const p = placeAtProgress(l.stops, progress ?? estimateProgress(l.stops, l.delayMin ?? 0, now));
  return p && [p.lon, p.lat];
}

type Shown = { lat: number; lon: number; km?: number; legId?: string };

/**
 * The route: each leg's track (the line through every station it passes, else straight between its stops), every
 * station as a small dot (stops bigger; passed ones grey, the line behind the train grey), labelled markers where the
 * trip starts and ends and where the passenger changes trains (`points`, coloured by the change's level), and the one
 * moving train, gliding along the track between updates and pointing the way it goes. `follow`: the map keeps the
 * train in view like navigation until the passenger drags or zooms ("Re-centre" brings it back). Needs no tiles.
 * `junctions`: unlabelled change dots (older callers); `pins`: a map of pins only (hotels near the station).
 */
export function RouteMap({ legs, now, progress, runningLegId, junctions = [], points, pins, estimated, train, height = 220, follow, lang = 'en', mode, onOpenMap, onOfflineTimes, labels }: {
  legs: LegView[]; now: number; progress?: number; runningLegId?: string; junctions?: { code: string; color: string }[];
  points?: MapPoint[]; pins?: Pin[]; estimated?: boolean; train?: TrainAt | null; height?: number; follow?: boolean; lang?: Lang;
  /** trip screen: 'preview' (Overview: small, "Open map" on top) or 'full' (Map tab: Re-centre / All stops / Offline times under it) */
  mode?: 'preview' | 'full'; onOpenMap?: () => void; onOfflineTimes?: () => void;
  labels?: { openMap: string; recentre: string; allStops: string; offlineTimes: string };
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const trainMk = useRef<maplibregl.Marker | null>(null);
  const ready = useRef(false);
  const fitted = useRef('');
  const labelEl = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<Shown | null>(null);
  const raf = useRef(0);
  const [following, setFollowing] = useState(true);
  const followRef = useRef(following);
  followRef.current = following;

  const tracks = legs.map((l) => legTrack(l));
  const coords = tracks.flatMap((t) => t?.path.map(([la, lo]) => [lo, la] as [number, number]) ?? []);
  // a map of pins only (hotels near the station) has no route but still needs the map
  const fallback = !coords.length && !pins?.length;
  // the train: given by the caller (Live), else from progress or the timetable on the running leg
  const leg = legs.find((l) => l.id === runningLegId);
  const pt = train ? [train.lon, train.lat] as [number, number] : leg ? trainPoint(leg, now, progress) : null;
  const kind: MarkerKind = train?.kind ?? (estimated ? 'estimate' : 'live');
  const label = train?.label ?? '';
  const canFollow = !!follow && !!pt;
  // what the route layers and markers depend on (not the train: it moves on its own, without redrawing or refitting)
  const sig = JSON.stringify([legs.map((l) => [l.stops?.map((s) => s.code), l.path?.length ?? 0]), junctions, points, pins?.map((p) => [p.lat, p.lon, p.label])]);
  // what the framing depends on: the stops and pins only (a change of colour at a junction never undoes the passenger's zoom)
  const frameSig = JSON.stringify([legs.map((l) => l.stops?.map((s) => s.code)), pins?.map((p) => [p.lat, p.lon])]);

  useEffect(() => {
    if (fallback || !el.current || map.current) return;
    const center = coords[0] ?? (pins?.length ? [pins[0].lon, pins[0].lat] as [number, number] : undefined);
    // no turning or tilting: north stays up, so the train's arrow points the real way
    const m = new maplibregl.Map({ container: el.current, style: STYLE_URL, attributionControl: { compact: true }, interactive: true, center, zoom: 5, dragRotate: false, pitchWithRotate: false, touchPitch: false });
    m.touchZoomRotate.disableRotation();
    map.current = m;
    // draw as soon as the style is ready ('load' also waits for every terrain tile: 6-15 s on a phone); the line and
    // markers need no tiles
    // credit stays, one tap away, without covering the route (or the hotel pins): MapLibre opens it when the credits
    // arrive with the tile source, after the style has loaded, so close it then, once
    const collapse = () => {
      const a = el.current?.querySelector('.maplibregl-ctrl-attrib');
      if (!a || a.classList.contains('maplibregl-attrib-empty')) return;
      if (a.classList.contains('maplibregl-compact')) { a.classList.remove('maplibregl-compact-show'); a.removeAttribute('open'); }
      m.off('sourcedata', collapse); // a wide map shows the credit line in full
    };
    m.on('sourcedata', collapse);
    m.once('style.load', () => { ready.current = true; drawRef.current(); collapse(); });
    // No style (offline, blocked, or a network that hangs): a plain background so the route and markers still draw.
    // Tiles that fail later just leave the style's own background.
    const plain = () => { if (ready.current || (m as any)._namaPlain) return; (m as any)._namaPlain = true; m.setStyle(PLAIN); m.once('style.load', () => { ready.current = true; drawRef.current(); }); };
    m.on('error', plain);
    m.on('move', () => placeRef.current());
    // the passenger moved or zoomed the map by hand: stop following the train (our own easeTo has no originalEvent)
    const byHand = (e: any) => { if (e?.originalEvent && followRef.current) setFollowing(false); };
    m.on('dragstart', byHand); m.on('zoomstart', byHand);
    const wait = setTimeout(plain, STYLE_WAIT_MS);
    return () => { clearTimeout(wait); cancelAnimationFrame(raf.current); m.remove(); map.current = null; trainMk.current = null; markers.current = []; ready.current = false; fitted.current = ''; shown.current = null; };
  }, [fallback]);

  /**
   * Station dots and the grey line behind the train: legs before the train's are passed, its own up to the train
   * icon as shown (mid-glide too), so the grey never runs ahead of the icon.
   */
  function progressData(): { dots: GeoJSON.FeatureCollection; done: GeoJSON.FeatureCollection } {
    const at = shown.current ?? (train ? { km: train.km, legId: train.legId } : null);
    const ti = at?.legId ? legs.findIndex((l) => l.id === at.legId) : -1;
    const dots: GeoJSON.Feature[] = [], done: GeoJSON.Feature[] = [];
    tracks.forEach((t, li) => {
      if (!t) return;
      const own = li === ti && at?.km !== undefined ? passedPart(t, at.km) : null;
      const all = ti > li;
      for (const s of t.stns) dots.push({ type: 'Feature', properties: { name: s.name, halt: s.halt, passed: all || !!own?.passed.has(s.i) }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
      const line = all ? t.path : own?.line ?? [];
      if (line.length >= 2) done.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line.map(([la, lo]) => [lo, la]) } });
    });
    return { dots: { type: 'FeatureCollection', features: dots }, done: { type: 'FeatureCollection', features: done } };
  }
  function paintProgress() {
    const m = map.current; if (!m || !ready.current) return;
    const p = progressData();
    (m.getSource('stations') as maplibregl.GeoJSONSource | undefined)?.setData(p.dots);
    (m.getSource('route-done') as maplibregl.GeoJSONSource | undefined)?.setData(p.done);
  }

  function draw() {
    const m = map.current; if (!m || !ready.current) return;
    const lines = tracks.filter((t): t is Track => !!t).map((t) => ({ type: 'Feature' as const, properties: { real: t.real }, geometry: { type: 'LineString' as const, coordinates: t.path.map(([la, lo]) => [lo, la]) } }));
    const pg = progressData();
    const set = (id: string, data: GeoJSON.FeatureCollection, add: () => void) => { const src = m.getSource(id) as maplibregl.GeoJSONSource | undefined; if (src) src.setData(data); else { m.addSource(id, { type: 'geojson', data }); add(); } };
    set('route', { type: 'FeatureCollection', features: lines }, () => m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1667F2', 'line-width': 4, 'line-opacity': 0.9 } }));
    // the part already travelled, grey over the blue
    set('route-done', pg.done, () => m.addLayer({ id: 'route-done', type: 'line', source: 'route-done', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#94A3B8', 'line-width': 4, 'line-opacity': 0.95 } }));
    // every station on the way as a small translucent dot (a circle layer needs no tiles or fonts): stops bigger,
    // stations passed without stopping only once zoomed in, passed ones grey
    set('stations', pg.dots, () => m.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: {
      // stations passed without stopping show from zoom 7 (the follow zoom 8 already shows them)
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'halt'], 3, 0], 7, ['case', ['get', 'halt'], 3.5, 2], 10, ['case', ['get', 'halt'], 4.5, 3]],
      'circle-color': ['case', ['get', 'passed'], '#94A3B8', '#1667F2'], 'circle-opacity': ['case', ['get', 'passed'], 0.6, 0.4],
      'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1, 'circle-stroke-opacity': 0.8 } }));
    if (box.current) { box.current.dataset.stations = String(pg.dots.features.length); box.current.dataset.track = tracks.some((t) => t?.real) ? 'route' : 'stops'; }
    markers.current.forEach((x) => x.remove()); markers.current = [];
    const mk = (html: string, ll: [number, number], title?: string) => { const d = document.createElement('div'); d.innerHTML = html; d.title = title ?? ''; markers.current.push(new maplibregl.Marker({ element: d }).setLngLat(ll).addTo(m)); };
    if (points) {
      // start and end (labelled, distinct), and a bigger ring with a label at each change station
      for (const p of points) {
        const cls = p.kind === 'change' ? 'mk-change' : `mk-stop mk-${p.kind}`;
        mk(`<div class="mk-pt ${cls}" data-code="${esc(p.code)}" role="img" aria-label="${esc(p.label)}"${p.color ? ` style="--pt:${esc(p.color)}"` : ''}><span class="mk-tag">${esc(p.label)}</span></div>`, [p.lon, p.lat], p.label);
      }
    } else {
      for (const l of legs) for (const s of l.stops ?? []) if (s === l.stops![0] || s === l.stops![l.stops!.length - 1]) mk(`<div class="mk-stop"></div>`, [s.lon, s.lat], s.name);
    }
    for (const j of junctions) { const s = legs.flatMap((l) => l.stops ?? []).find((x) => x.code === j.code); if (s) mk(`<div class="mk-junction" style="background:${j.color}"></div>`, [s.lon, s.lat], s.name); }
    for (const p of pins ?? []) mk(`<a class="mk-pin" style="background:${p.color}" ${p.href ? `href="${p.href}" target="_blank" rel="noopener noreferrer"` : ''}>${p.label}</a>`, [p.lon, p.lat]);
    m.resize(); // the container is taller on laptops; without this the route is framed for the old size
    // frame the route once (and when it changes), not on every GPS fix: the passenger may have zoomed in
    const all = pins?.length ? pins.map((p) => [p.lon, p.lat] as [number, number]) : coords;
    if (all.length && fitted.current !== frameSig) { fitted.current = frameSig; const b = all.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(all[0], all[0])); m.fitBounds(b, { padding: points ? { top: 56, bottom: 36, left: 36, right: 36 } : 36, maxZoom: 14, duration: 0 }); }
    moveTrain();
    flipTags();
  }
  /** Keep the train in view (navigation style), never zooming out from where the passenger is. */
  function followTrain(to: [number, number], instant = false) {
    const m = map.current; if (!m || !ready.current || !follow || !followRef.current) return;
    m.easeTo({ center: to, zoom: Math.max(m.getZoom(), FOLLOW_ZOOM), duration: instant || reducedMotion() ? 0 : 1000 });
  }
  /**
   * The train marker is made once and moved: each new place (a GPS fix, a poll, the clock) glides there along the
   * track (requestAnimationFrame), so it follows the curves. `data-lat`/`data-lon` say where it is going at once.
   */
  function moveTrain() {
    const m = map.current; if (!m || !ready.current) return;
    if (!pt) { cancelAnimationFrame(raf.current); trainMk.current?.remove(); trainMk.current = null; shown.current = null; return; }
    let first = false;
    if (!trainMk.current) {
      const d = document.createElement('div');
      d.className = 'mk-train'; d.setAttribute('role', 'img'); d.innerHTML = `<span class="mk-dir" aria-hidden="true"></span>${TRAIN_SVG}`;
      trainMk.current = new maplibregl.Marker({ element: d }).setLngLat(pt).addTo(m);
      first = true;
    }
    const d = trainMk.current.getElement();
    d.className = `mk-train ${kind === 'live' ? '' : 'est'} ${kind}`;
    d.dataset.lat = pt[1].toFixed(6); d.dataset.lon = pt[0].toFixed(6); d.dataset.kind = kind;
    if (train?.bearing !== undefined) { d.dataset.bearing = String(train.bearing); d.style.setProperty('--brg', `${train.bearing}deg`); d.classList.add('dir'); }
    d.setAttribute('aria-label', label || 'Train'); d.title = label || 'Train';
    glide({ lat: pt[1], lon: pt[0], km: train?.km, legId: train?.legId }); // greys what is passed once it gets there
    followTrain(pt, first);
    placeLabel();
  }
  function glide(to: Shown) {
    const mk = trainMk.current; if (!mk) return;
    cancelAnimationFrame(raf.current);
    const from = shown.current;
    const put = (p: Shown) => { shown.current = p; mk.setLngLat([p.lon, p.lat]); };
    // the grey line behind the train follows the icon as it glides (a few times a second), never ahead of it: a
    // new fix before a glide ends (GPS every second) restarts from where the icon is, and the grey keeps up
    if (!from || reducedMotion() || distKm(from.lat, from.lon, to.lat, to.lon) > GLIDE_MAX_KM) { put(to); paintProgress(); return; }
    if (from.lat === to.lat && from.lon === to.lon) { paintProgress(); return; }
    // along the track when both places are on the same leg's track, else in a straight line
    const tr = train?.track && from.legId === to.legId && from.km !== undefined && to.km !== undefined ? train.track : undefined;
    const t0 = performance.now();
    let painted = t0;
    const step = (t: number) => {
      const f = ease(Math.min(1, (t - t0) / GLIDE_MS));
      if (f >= 1) { put(to); paintProgress(); return; }
      if (tr) { const p = pointAt(tr, from.km! + (to.km! - from.km!) * f); put({ lat: p.lat, lon: p.lon, km: p.km, legId: to.legId }); }
      // a straight glide (no shared track) keeps the grey where it was until the icon arrives
      else put({ lat: from.lat + (to.lat - from.lat) * f, lon: from.lon + (to.lon - from.lon) * f, km: from.km, legId: from.legId });
      if (t - painted >= PAINT_EVERY_MS) { painted = t; paintProgress(); }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }
  /**
   * The label sits in a top corner, or a bottom one when the train is in the top half (never over the train). While
   * following, the train is at the centre: the label stays at the bottom (no jumping; the top row has the button).
   */
  function placeLabel() {
    flipTags();
    const m = map.current, l = labelEl.current;
    if (!m || !l || !pt) return;
    l.classList.toggle('low', (!!follow && followRef.current) || m.project(pt).y < m.getContainer().clientHeight / 2);
  }
  /** A start/change/end label on the right half of the map goes on the marker's left, so it never runs off the edge. */
  function flipTags() {
    const m = map.current; if (!m || !ready.current) return;
    const w = m.getContainer().clientWidth;
    for (const mk of markers.current) { const d = mk.getElement().firstElementChild as HTMLElement | null; if (d?.classList.contains('mk-pt')) d.classList.toggle('left', m.project(mk.getLngLat()).x > w * 0.55); }
  }
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const placeRef = useRef(placeLabel);
  placeRef.current = placeLabel;
  useEffect(() => draw(), [sig]);
  useEffect(() => moveTrain(), [pt?.[0], pt?.[1], kind, label, train?.bearing]);
  // "Re-centre": back to the train at once
  useEffect(() => { if (following && pt) followTrain(pt); placeLabel(); }, [following]);
  // the trip screen makes the map taller on the Map tab: redraw at the new size
  useEffect(() => { map.current?.resize(); }, [height]);
  /** "All stops": the whole route in view (stops following the train) */
  function fitAll() {
    const m = map.current; if (!m || !coords.length) return;
    setFollowing(false);
    const b = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    m.fitBounds(b, { padding: { top: 56, bottom: 36, left: 36, right: 36 }, maxZoom: 14, duration: reducedMotion() ? 0 : 600 });
  }
  /** "Re-centre": follow the train again (no train yet: the whole route) */
  function recentre() { if (!canFollow) { fitAll(); return; } if (following && pt) followTrain(pt); else setFollowing(true); }

  if (fallback && !pins?.length) return null;
  const mt = mapText(lang);
  return (
    <div ref={box} className={`map-box ${mode ?? ''}`} data-follow={canFollow ? (following ? 'on' : 'off') : undefined}>
      <div ref={el} className="map" style={{ height }} />
      {label && <div ref={labelEl} className={`map-label ${kind}`} role="status" aria-live="polite"><span className="dot" />{label}</div>}
      {!mode && canFollow && <button type="button" className={`map-follow ${following ? 'on' : ''}`} aria-pressed={following} onClick={() => setFollowing(!following)}><Icon name="navigation" size={15} />{following ? mt.stopFollow : mt.recentre}</button>}
      {mode === 'preview' && onOpenMap && <button type="button" className="map-open" onClick={onOpenMap}>{labels?.openMap}</button>}
      {mode === 'full' && labels && (
        <div className="map-ctrls">
          <button type="button" className={`map-ctrl ${canFollow && following ? 'on' : ''}`} aria-pressed={canFollow ? following : undefined} onClick={recentre}><Icon name="navigation" size={16} />{labels.recentre}</button>
          <button type="button" className="map-ctrl" onClick={fitAll}><Icon name="map" size={16} />{labels.allStops}</button>
          {onOfflineTimes && <button type="button" className="map-ctrl" onClick={onOfflineTimes}><Icon name="wifiOff" size={16} />{labels.offlineTimes}</button>}
        </div>
      )}
    </div>
  );
}

/** Plain list of stops with the train's place marked: works with no map tiles at all. delayMin: the phone's estimate. */
export function StopList({ leg, now, delayMin }: { leg: LegView; now: number; delayMin?: number }) {
  if (!leg.stops?.length) return null;
  const delay = (delayMin ?? leg.delayMin ?? 0) * 60_000;
  return (
    <ol className="stops">
      {leg.stops.map((s) => {
        const t = (s.arr ?? s.dep ?? 0) + delay;
        const passed = now >= t;
        return <li key={s.code} className={passed ? 'passed' : ''}><span>{s.name}</span><small>{new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</small></li>;
      })}
    </ol>
  );
}
