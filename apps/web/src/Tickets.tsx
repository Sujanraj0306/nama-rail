import { useRef, useState } from 'react';
import { api, Created, Station, TrainInput, tripsAdded } from './api';
import { addDays, fitWithin, istYmd, pretty } from './flow';
import { Dict, errText, Lang } from './i18n';
import { Icon } from './Icon';
import { navigate } from './nav';
import { StationInput } from './StationInput';

/** Warnings from adding tickets (e.g. "saved as 2 separate trips"), shown once on the trip page. */
export const WARN_KEY = 'nama:warn';
/**
 * After a create call: save the trip(s) and open the first. A trip the account or phone already had (duplicate) opens
 * as it is, with "You already have this trip." instead of the "Is this the whole trip?" step.
 */
export function opened(r: Created, title: string, via: 'ticket' | 'train' | 'search', dupNote: string, ask = true) {
  tripsAdded(r, title, via);
  const warnings = r.duplicate ? [dupNote] : r.warnings ?? [];
  if (warnings.length) sessionStorage.setItem(WARN_KEY, JSON.stringify({ token: r.token, warnings }));
  navigate(`/t/${r.token}${ask && !r.duplicate ? '?new=1' : ''}`);
}

/** Screenshot -> JPEG data URL no larger than 1600 px on its longer side (keeps the upload small on mobile data). */
export async function shrinkImage(file: Blob, max = 1600): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('bad-image')); i.src = url; });
    const { w, h } = fitWithin(img.naturalWidth, img.naturalHeight, max);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

/** Add your tickets: paste PNRs / SMS, a ticket screenshot, or a train number and date (no PNR). */
export function AddTickets({ t, lang }: { t: Dict; lang: Lang }) {
  const [tab, setTab] = useState<'paste' | 'photo' | 'train'>('paste');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // one request at a time: a second tap before the answer does nothing (no second trip)
  const inFlight = useRef(false);
  async function run(fn: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setErr('');
    try { await fn(); } catch (e: any) { setErr(e.message === 'bad-image' ? (lang === 'hi' ? 'यह तस्वीर नहीं खुली। PNG या JPEG स्क्रीनशॉट चुनें।' : 'Could not open that picture. Use a PNG or JPEG screenshot.') : errText(e, lang)); } finally { inFlight.current = false; setBusy(false); }
  }
  const tabs = [['paste', 'paste', t.tabPaste], ['photo', 'camera', t.tabPhoto], ['train', 'hash', t.tabTrain]] as const;
  return (
    <section className="card add" aria-labelledby="add-tickets-h">
      <div><h2 id="add-tickets-h"><Icon name="ticket" size={19} />{t.addTickets}</h2><p className="muted small">{t.addTicketsSub}</p></div>
      <div className="seg small3" role="tablist">
        {tabs.map(([k, ic, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setErr(''); }}><Icon name={ic} size={16} />{l}</button>)}
      </div>
      {tab === 'paste' && <>
        <p className="muted small">{t.pasteHint}</p>
        <textarea aria-label={t.paste} value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="PNR: 24xxxxxx91, Trn: 12xxx, DOJ: 24-12-26 …" />
        <button className="primary wide" disabled={busy || !text.trim()} onClick={() => run(async () => opened(await api.create({ text, lang }), lang === 'hi' ? 'नई यात्रा' : 'New trip', 'ticket', t.dupTrip))}>{busy ? '…' : t.addTrip}</button>
      </>}
      {tab === 'photo' && <>
        <p className="muted small">{t.photoHint}</p>
        <label className={`btn secondary wide file ${busy ? 'busy' : ''}`}>
          <Icon name="camera" size={17} />{busy ? t.photoReading : t.photoPick}
          <input type="file" accept="image/*" disabled={busy} onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = '';
            if (f) run(async () => opened(await api.create({ image: await shrinkImage(f), lang }), lang === 'hi' ? 'नई यात्रा' : 'New trip', 'ticket', t.dupTrip));
          }} />
        </label>
      </>}
      {tab === 'train' && <>
        <p className="muted small">{t.trainHint}</p>
        <TrainForm t={t} lang={lang} busy={busy} onSubmit={(x, from, to) => run(async () => opened(await api.create({ trains: [x], lang }), `${pretty(from.name, from.code)} → ${pretty(to.name, to.code)}`, 'train', t.dupTrip))} />
      </>}
      {err && <p className="error" role="alert">{err}</p>}
    </section>
  );
}

/** Train number + date + where you get on and off. Also used to add the next train of a trip. */
export function TrainForm({ t, lang, busy, onSubmit, initial }: {
  t: Dict; lang: Lang; busy: boolean; onSubmit: (x: TrainInput, from: Station, to: Station) => void; initial?: { date?: string; from?: Station | null };
}) {
  const today = istYmd(Date.now());
  const [no, setNo] = useState('');
  const [date, setDate] = useState(initial?.date ?? today);
  const [from, setFrom] = useState<Station | null>(initial?.from ?? null);
  const [to, setTo] = useState<Station | null>(null);
  const [err, setErr] = useState('');
  return (
    <form className="trainform" onSubmit={(e) => {
      e.preventDefault();
      if (!/^\d{5}$/.test(no.trim())) { setErr(lang === 'hi' ? 'ट्रेन नंबर 5 अंकों का होता है, जैसे 12554।' : 'Train number is 5 digits, like 12554.'); return; }
      if (!from || !to) { setErr(t.pickStation); return; }
      setErr('');
      onSubmit({ trainNo: no.trim(), date, from: from.code, to: to.code }, from, to);
    }}>
      <div className="fields3">
        <label className="field"><span className="field-label">{t.trainNo}</span>
          <input name="trainNo" inputMode="numeric" autoComplete="off" maxLength={5} placeholder="12554" value={no} onChange={(e) => setNo(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="field"><span className="field-label">{t.date}</span>
          <input type="date" name="trainDate" value={date} min={addDays(today, -2)} max={addDays(today, 120)} onChange={(e) => setDate(e.target.value || today)} /></label>
      </div>
      <div className="fields2">
        <StationInput name="boardAt" label={t.boardAt} value={from} onChange={setFrom} placeholder={t.stationPh} empty={t.noStations} />
        <StationInput name="getOffAt" label={t.getOffAt} value={to} onChange={setTo} placeholder={t.stationPh} empty={t.noStations} />
      </div>
      <button className="primary wide" type="submit" disabled={busy}>{busy ? '…' : t.addTrain}</button>
      {err && <p className="error" role="alert">{err}</p>}
    </form>
  );
}
