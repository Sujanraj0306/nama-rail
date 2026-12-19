import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { estimateProgress, placeAtProgress } from '@nama/engine';
import type { LegView } from './api';
import type { MarkerKind } from './offline';
import { STYLE_URL } from './tiles';
import type { MapPoint } from './trip';

export interface Pin { lat: number; lon: number; label: string; color: string; href?: string }
/** Where to draw the train and the words beside it ("Live position · 9:41 pm", "Estimate", "Estimate from GPS"). */
export interface TrainAt { lat: number; lon: number; kind: MarkerKind; label: string }

const TRAIN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 21l2-3M16 21l-2-3"/></svg>';
/** A plain background: the route line, station dots and markers need no tiles. */
const PLAIN: maplibregl.StyleSpecification = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#EAF2FD' } }] };
/** No style after this long (a hung network on the train): go plain. */
const STYLE_WAIT_MS = 10_000;

const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Train position along a leg from progress (0..1), else from schedule + delay (older callers). */
function trainPoint(l: LegView, now: number, progress?: number): [number, number] | null {
  if (!l.stops || l.stops.length < 2) return null;
  const p = placeAtProgress(l.stops, progress ?? estimateProgress(l.stops, l.delayMin ?? 0, now));
  return p && [p.lon, p.lat];
}

/**
 * The route: every station as a small translucent dot, labelled markers where the trip starts and ends and where the
 * passenger changes trains (`points`, coloured by the change's level), and the one moving train marker. Needs no tiles.
 * `junctions`: unlabelled change dots (older callers); `pins`: a map of pins only (hotels near the station).
 */
export function RouteMap({ legs, now, progress, runningLegId, junctions = [], points, pins, estimated, train, height = 220 }: {
  legs: LegView[]; now: number; progress?: number; runningLegId?: string; junctions?: { code: string; color: string }[];
  points?: MapPoint[]; pins?: Pin[]; estimated?: boolean; train?: TrainAt | null; height?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const trainMk = useRef<maplibregl.Marker | null>(null);
  const ready = useRef(false);
  const fitted = useRef('');
  const labelEl = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);

  const coords = legs.flatMap((l) => l.stops?.map((s) => [s.lon, s.lat] as [number, number]) ?? []);
  // a map of pins only (hotels near the station) has no route but still needs the map
  const fallback = !coords.length && !pins?.length;
  // the train: given by the caller (Live), else from progress or the timetable on the running leg
  const leg = legs.find((l) => l.id === runningLegId);
  const pt = train ? [train.lon, train.lat] as [number, number] : leg ? trainPoint(leg, now, progress) : null;
  const kind: MarkerKind = train?.kind ?? (estimated ? 'estimate' : 'live');
  const label = train?.label ?? '';
  // what the route layers and markers depend on (not the train: it moves on its own, without redrawing or refitting)
  const sig = JSON.stringify([legs.map((l) => l.stops?.map((s) => s.code)), junctions, points, pins?.map((p) => [p.lat, p.lon, p.label])]);
  // what the framing depends on: the stops and pins only (a change of colour at a junction never undoes the passenger's zoom)
  const frameSig = JSON.stringify([legs.map((l) => l.stops?.map((s) => s.code)), pins?.map((p) => [p.lat, p.lon])]);

  useEffect(() => {
    if (fallback || !el.current || map.current) return;
    const center = coords[0] ?? (pins?.length ? [pins[0].lon, pins[0].lat] as [number, number] : undefined);
    const m = new maplibregl.Map({ container: el.current, style: STYLE_URL, attributionControl: { compact: true }, interactive: true, center, zoom: 5 });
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
    const wait = setTimeout(plain, STYLE_WAIT_MS);
    return () => { clearTimeout(wait); m.remove(); map.current = null; trainMk.current = null; markers.current = []; ready.current = false; fitted.current = ''; };
  }, [fallback]);

  function draw() {
    const m = map.current; if (!m || !ready.current) return;
    const lines = legs.filter((l) => l.stops?.length).map((l) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: l.stops!.map((s) => [s.lon, s.lat]) } }));
    const dots = legs.flatMap((l) => (l.stops ?? []).map((s) => ({ type: 'Feature' as const, properties: { name: s.name }, geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] } })));
    const set = (id: string, data: GeoJSON.FeatureCollection, add: () => void) => { const src = m.getSource(id) as maplibregl.GeoJSONSource | undefined; if (src) src.setData(data); else { m.addSource(id, { type: 'geojson', data }); add(); } };
    set('route', { type: 'FeatureCollection', features: lines }, () => m.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#1667F2', 'line-width': 4, 'line-opacity': 0.9 } }));
    // every station on the way as a small translucent dot (a circle layer needs no tiles or fonts)
    set('stations', { type: 'FeatureCollection', features: dots }, () => m.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: { 'circle-radius': 3, 'circle-color': '#1667F2', 'circle-opacity': 0.4, 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1, 'circle-stroke-opacity': 0.8 } }));
    if (box.current) box.current.dataset.stations = String(dots.length);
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
    moveTrain();
    m.resize(); // the container is taller on laptops; without this the route is framed for the old size
    // frame the route once (and when it changes), not on every GPS fix: the passenger may have zoomed in
    const all = pins?.length ? pins.map((p) => [p.lon, p.lat] as [number, number]) : coords;
    if (all.length && fitted.current !== frameSig) { fitted.current = frameSig; const b = all.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(all[0], all[0])); m.fitBounds(b, { padding: points ? { top: 56, bottom: 36, left: 36, right: 36 } : 36, maxZoom: 14, duration: 0 }); }
    flipTags();
  }
  /** The train marker is made once and moved: each new place (a GPS fix, a poll, the clock) moves it at once. */
  function moveTrain() {
    const m = map.current; if (!m || !ready.current) return;
    if (!pt) { trainMk.current?.remove(); trainMk.current = null; return; }
    if (!trainMk.current) {
      const d = document.createElement('div');
      d.className = 'mk-train'; d.setAttribute('role', 'img'); d.innerHTML = TRAIN_SVG;
      trainMk.current = new maplibregl.Marker({ element: d }).setLngLat(pt).addTo(m);
    }
    const d = trainMk.current.getElement();
    d.className = `mk-train ${kind === 'live' ? '' : 'est'} ${kind}`;
    d.dataset.lat = pt[1].toFixed(6); d.dataset.lon = pt[0].toFixed(6); d.dataset.kind = kind;
    d.setAttribute('aria-label', label || 'Train'); d.title = label || 'Train';
    trainMk.current.setLngLat(pt);
    placeLabel();
  }
  /** The label sits in a top corner, or a bottom one when the train is in the top half (never over the train). */
  function placeLabel() {
    flipTags();
    const m = map.current, l = labelEl.current;
    if (!m || !l || !pt) return;
    l.classList.toggle('low', m.project(pt).y < m.getContainer().clientHeight / 2);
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
  useEffect(() => moveTrain(), [pt?.[0], pt?.[1], kind, label]);

  if (fallback && !pins?.length) return null;
  return (
    <div ref={box} className="map-box">
      <div ref={el} className="map" style={{ height }} />
      {label && <div ref={labelEl} className={`map-label ${kind}`} role="status" aria-live="polite"><span className="dot" />{label}</div>}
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
