import type { TripView } from './api';

/** The trip as a calendar file (.ics), one event per train (the same file the trip screen saves). */
export function downloadIcs(v: TripView) {
  const f = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ev = v.legs.map((l) => `BEGIN:VEVENT\nUID:${v.token}-${l.id}@namarail\nDTSTAMP:${f(Date.now())}\nDTSTART:${f(l.schedDep)}\nDTEND:${f(l.schedArr)}\nSUMMARY:${l.trainName ?? l.trainNo}: ${l.fromName ?? l.from} → ${l.toName ?? l.to}\nDESCRIPTION:Live status: ${location.origin}/t/${v.token}\nEND:VEVENT`).join('\n');
  const blob = new Blob([`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Nama Rail//EN\n${ev}\nEND:VCALENDAR`], { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'nama-rail-trip.ics'; a.click();
}

/** Share the read-only family link (/f/<family>): the phone's share sheet, else the clipboard. True when copied. */
export async function shareFamily(v: TripView, title: string): Promise<boolean> {
  if (!v.family) return false;
  const url = `${location.origin}/f/${v.family}`;
  if (navigator.share) { await navigator.share({ title, url }); return false; }
  await navigator.clipboard.writeText(url); return true;
}
