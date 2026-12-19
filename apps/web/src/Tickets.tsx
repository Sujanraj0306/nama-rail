import { useRef, useState } from 'react';
import { api, Created, Station, TrainInput, tripsAdded } from './api';
import { addDays, fitWithin, istYmd, pretty } from './flow';
import { Dict, errText, Lang } from './i18n';
import { Icon } from './Icon';
import { navigate } from './nav';
import { StationInput } from './StationInput';
import { clearPnr, keepPnr, keptPnr, maskPnr, offersTrainNo, pnrForMask, pnrFromError } from './pendingPnr';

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

/** The e-ticket PDF as a data URL (pictures are shrunk instead); the server's limit is 4 MB. */
const MAX_FILE = 4 * 1024 * 1024;
function readPdf(file: Blob): Promise<string> {
  if (file.size > MAX_FILE) return Promise.reject(new Error('too-large'));
  return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error('bad-image')); r.readAsDataURL(file); });
}

/** Add your tickets: paste PNRs / SMS, a ticket screenshot or PDF, or a train number and date (no PNR). */
export function AddTickets({ t, lang }: { t: Dict; lang: Lang }) {
  const [tab, setTab] = useState<'paste' | 'photo' | 'train'>('paste');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // the PNR could not be checked: offer the Train no. tab (the PNR, when known, goes with the train)
  const [byNumber, setByNumber] = useState(false);
  const [kept, setKept] = useState<string | undefined>(() => keptPnr());
  // one request at a time: a second tap before the answer does nothing (no second trip)
  const inFlight = useRef(false);
  async function run(fn: () => Promise<void>, typed = '') {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setErr(''); setByNumber(false);
    try { await fn(); }
    catch (e: any) {
      setErr(e.message === 'bad-image' ? (lang === 'hi' ? 'यह फ़ाइल नहीं खुली। PNG या JPEG स्क्रीनशॉट या ई-टिकट PDF चुनें।' : 'Could not open that file. Use a PNG or JPEG screenshot or the e-ticket PDF.') : e.message === 'too-large' ? t.fileTooLarge : errText(e, lang));
      if (offersTrainNo(e?.code)) {
        setByNumber(true);
        const p = pnrForMask(typed, e?.params?.pnr) ?? pnrFromError(e?.params);
        if (p) { keepPnr(p); setKept(p); }
      }
    } finally { inFlight.current = false; setBusy(false); }
  }
  const dropKept = () => { clearPnr(); setKept(undefined); };
  const openTrainTab = () => { setTab('train'); setErr(''); setByNumber(false); };
  const tabs = [['paste', 'paste', t.tabPaste], ['photo', 'camera', t.tabPhoto], ['train', 'hash', t.tabTrain]] as const;
  return (
    <section className="card add" aria-labelledby="add-tickets-h">
      <div><h2 id="add-tickets-h"><Icon name="ticket" size={19} />{t.addTickets}</h2><p className="muted small">{t.addTicketsSub}</p></div>
      <div className="seg small3" role="tablist">
        {tabs.map(([k, ic, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => {
          // leaving the Train no. tab drops the kept PNR: it must never ride along with an unrelated train later
          if (tab === 'train' && k !== 'train') dropKept();
          setTab(k); setErr(''); setByNumber(false);
        }}><Icon name={ic} size={16} />{l}</button>)}
      </div>
      {tab === 'paste' && <>
        <p className="muted small">{t.pasteHint}</p>
        <textarea aria-label={t.paste} value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="PNR: 24xxxxxx91, Trn: 12xxx, DOJ: 24-12-26 …" />
        <button className="primary wide" disabled={busy || !text.trim()} onClick={() => run(async () => { const r = await api.create({ text, lang }); dropKept(); opened(r, lang === 'hi' ? 'नई यात्रा' : 'New trip', 'ticket', t.dupTrip); }, text)}>{busy ? '…' : t.addTrip}</button>
      </>}
      {tab === 'photo' && <>
        <p className="muted small">{t.photoHint}</p>
        <label className={`btn secondary wide file ${busy ? 'busy' : ''}`}>
          <Icon name="camera" size={17} />{busy ? t.photoReading : t.photoPick}
          <input type="file" accept="image/*,application/pdf" disabled={busy} onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = '';
            const pdf = !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
            if (f) run(async () => { const r = await api.create({ image: pdf ? await readPdf(f) : await shrinkImage(f), lang }); dropKept(); opened(r, lang === 'hi' ? 'नई यात्रा' : 'New trip', 'ticket', t.dupTrip); });
          }} />
        </label>
      </>}
      {tab === 'train' && <>
        <p className="muted small">{t.trainHint}</p>
        {kept && <div className="banner note pnr-kept"><Icon name="info" size={18} /><span>{t.pnrKept(maskPnr(kept))}</span>
          <button type="button" className="link small pnr-drop" onClick={dropKept}>{t.pnrDrop}</button></div>}
        <TrainForm t={t} lang={lang} busy={busy} onSubmit={(x, from, to) => run(async () => {
          const r = await api.create({ trains: [kept ? { ...x, pnr: kept } : x], lang });
          clearPnr(); setKept(undefined);
          opened(r, `${pretty(from.name, from.code)} → ${pretty(to.name, to.code)}`, 'train', t.dupTrip);
        })} />
      </>}
      {err && <p className="error" role="alert">{err}</p>}
      {byNumber && tab !== 'train' && <button className="secondary wide by-number" onClick={openTrainTab}><Icon name="hash" size={16} />{t.pnrByNumber}</button>}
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
