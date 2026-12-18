import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { estimateProgress } from '@nama/engine';
import type { LegView } from './api';

export interface Pin { lat: number; lon: number; label: string; color: string; href?: string }

/** Train position along a leg: from progress (0..1) when known, else from schedule + delay. */
function trainPoint(l: LegView, now: number, progress?: number): [number, number] | null {
  const s = l.stops;
  if (!s || s.length < 2) return null;
  const p = progress ?? estimateProgress(s, l.delayMin ?? 0, now);
  const seg: number[] = []; let total = 0;
  for (let i = 0; i < s.length - 1; i++) { const d = Math.hypot(s[i + 1].lat - s[i].lat, s[i + 1].lon - s[i].lon); seg.push(d); total += d; }
  let want = p * total;
  for (let i = 0; i < seg.length; i++) {
    if (want <= seg[i] || i === seg.length - 1) { const t = seg[i] ? Math.min(1, want / seg[i]) : 0; return [s[i].lon + (s[i + 1].lon - s[i].lon) * t, s[i].lat + (s[i + 1].lat - s[i].lat) * t]; }
    want -= seg[i];
  }
  return null;
}

export function RouteMap({ legs, now, progress, runningLegId, junctions, pins, estimated, height = 220 }: {
  legs: LegView[]; now: number; progress?: number; runningLegId?: string; junctions: { code: string; color: string }[];
  pins?: Pin[]; estimated?: boolean; height?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const ready = useRef(false);

  const coords = legs.flatMap((l) => l.stops?.map((s) => [s.lon, s.lat] as [number, number]) ?? []);
  // a map of pins only (hotels near the station) has no route but still needs the map
  const fallback = !coords.length && !pins?.length;

  useEffect(() => {
    if (fallback || !el.current || map.current) return;
    const center = coords[0] ?? (pins?.length ? [pins[0].lon, pins[0].lat] as [number, number] : undefined);
    const m = new maplibregl.Map({ container: el.current, style: 'https://tiles.openfreemap.org/styles/liberty', attributionControl: { compact: true }, interactive: true, center, zoom: 5 });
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
    m.once('style.load', () => { ready.current = true; draw(); collapse(); });
    // No tiles (offline or blocked): switch to a plain background so the route and markers still draw.
    m.on('error', () => { if (!ready.current && !(m as any)._namaPlain) { (m as any)._namaPlain = true; m.setStyle({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#EAF2FD' } }] }); m.once('style.load', () => { ready.current = true; draw(); }); } });
    return () => { m.remove(); map.current = null; ready.current = false; };
  }, [fallback]);

  function draw() {
    const m = map.current; if (!m || !ready.current) return;
    const lines = legs.filter((l) => l.stops?.length).map((l) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: l.stops!.map((s) => [s.lon, s.lat]) } }));
    const src = m.getSource('route') as maplibregl.GeoJSONSource | undefined;
    const data = { type: 'FeatureCollection' as const, features: lines };
    if (src) src.setData(data);
    else {
      m.addSource('route', { type: 'geojson', data });
      m.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#1667F2', 'line-width': 4, 'line-opacity': 0.9 } });
    }
    markers.current.forEach((x) => x.remove()); markers.current = [];
    const mk = (html: string, ll: [number, number], title?: string) => { const d = document.createElement('div'); d.innerHTML = html; d.title = title ?? ''; markers.current.push(new maplibregl.Marker({ element: d }).setLngLat(ll).addTo(m)); };
    for (const l of legs) for (const s of l.stops ?? []) if (s === l.stops![0] || s === l.stops![l.stops!.length - 1]) mk(`<div class="mk-stop"></div>`, [s.lon, s.lat], s.name);
    for (const j of junctions) { const s = legs.flatMap((l) => l.stops ?? []).find((x) => x.code === j.code); if (s) mk(`<div class="mk-junction" style="background:${j.color}"></div>`, [s.lon, s.lat], s.name); }
    for (const p of pins ?? []) mk(`<a class="mk-pin" style="background:${p.color}" ${p.href ? `href="${p.href}" target="_blank" rel="noopener noreferrer"` : ''}>${p.label}</a>`, [p.lon, p.lat]);
    const leg = legs.find((l) => l.id === runningLegId);
    const pt = leg && trainPoint(leg, now, progress);
    if (pt) mk(`<div class="mk-train ${estimated ? 'est' : ''}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 21l2-3M16 21l-2-3"/></svg></div>`, pt, 'Train');
    const all = pins?.length ? pins.map((p) => [p.lon, p.lat] as [number, number]) : coords;
    m.resize(); // the container is taller on laptops; without this the route is framed for the old size
    if (all.length) { const b = all.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(all[0], all[0])); m.fitBounds(b, { padding: 36, maxZoom: 14, duration: 0 }); }
  }
  useEffect(draw);

  if (fallback && !pins?.length) return null;
  return <div ref={el} className="map" style={{ height }} />;
}

/** Plain list of stops with the train's place marked: works with no map tiles at all. */
export function StopList({ leg, now }: { leg: LegView; now: number }) {
  if (!leg.stops?.length) return null;
  const delay = (leg.delayMin ?? 0) * 60_000;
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
