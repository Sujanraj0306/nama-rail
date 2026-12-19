import { ReactNode, useRef, useState } from 'react';
import { api, Created, Station, TrainInput, TripView, tripsAdded, tripSummary } from './api';
import { addDays, fitWithin, istYmd, pretty, short } from './flow';
import { Dict, errText, Lang, time } from './i18n';
import { BottomSheet } from './BottomSheet';
import { homeText } from './i18n-home';
import { shellText } from './i18n-shell';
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
  saveCreated(r, title, via, dupNote);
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

/** Saves the trip(s) a create call made (My trips, the WhatsApp pop-up) and keeps its warnings for the trip page. */
export function saveCreated(r: Created, title: string, via: 'ticket' | 'train' | 'search', dupNote: string) {
  tripsAdded(r, title, via);
  const warnings = r.duplicate ? [dupNote] : r.warnings ?? [];
  if (warnings.length) sessionStorage.setItem(WARN_KEY, JSON.stringify({ token: r.token, warnings }));
}

interface Found { r: Created; view?: TripView | null }

/**
 * Add your ticket (Home, Figma): heading, the PNR field with its search button, then Scan image (screenshot or PDF),
 * Paste SMS and Train number (opens the train-number form under the card). `search` (Search trains) comes after. A ticket that makes a trip
 * opens the "Ticket found" sheet; a PNR that cannot be checked opens the same sheet with "Add the train by number".
 */
export function AddTickets({ t, lang, search }: { t: Dict; lang: Lang; search?: ReactNode }) {
  const h = homeText(lang);
  const [pnr, setPnr] = useState('');
  const [text, setText] = useState('');
  const [sms, setSms] = useState(false);
  const [busy, setBusy] = useState<'' | 'pnr' | 'sms' | 'photo' | 'train'>('');
  const [err, setErr] = useState('');
  // a PNR that could not be checked: its message in the sheet, with the way on (add the train by number)
  const [failed, setFailed] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [kept, setKept] = useState<string | undefined>(() => keptPnr());
  const [train, setTrain] = useState(() => !!keptPnr());
  const trainRef = useRef<HTMLElement>(null);
  // one request at a time: a second tap before the answer does nothing (no second trip)
  const inFlight = useRef(false);
  const newTitle = lang === 'hi' ? 'नई यात्रा' : 'New trip';
  async function run(kind: typeof busy, fn: () => Promise<void>, typed = '') {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(kind); setErr(''); setFailed('');
    try { await fn(); }
    catch (e: any) {
      const m = e.message === 'bad-image' ? (lang === 'hi' ? 'यह फ़ाइल नहीं खुली। PNG या JPEG स्क्रीनशॉट या ई-टिकट PDF चुनें।' : 'Could not open that file. Use a PNG or JPEG screenshot or the e-ticket PDF.') : e.message === 'too-large' ? t.fileTooLarge : errText(e, lang);
      if (offersTrainNo(e?.code)) {
        setFailed(m);
        const p = pnrForMask(typed, e?.params?.pnr) ?? pnrFromError(e?.params);
        if (p) { keepPnr(p); setKept(p); }
      } else setErr(m);
    } finally { inFlight.current = false; setBusy(''); }
  }
  const dropKept = () => { clearPnr(); setKept(undefined); };
  /** a ticket made a trip: the "Ticket found" sheet (a trip already saved opens as before, "You already have this trip.") */
  function made(r: Created) {
    dropKept();
    if (r.duplicate) { opened(r, newTitle, 'ticket', t.dupTrip); return; }
    setFound({ r });
    api.trip(r.token).then((x) => setFound((f) => (f?.r === r ? { r, view: x.view } : f)), () => setFound((f) => (f?.r === r ? { r, view: null } : f)));
  }
  const create = (kind: typeof busy, body: { text?: string; image?: string }, typed = '') => run(kind, async () => made(await api.create({ ...body, lang })), typed);
  /** leaving the sheet: the trip is saved now (so the WhatsApp pop-up never opens over the sheet), then where the button goes */
  function leave(to?: string) {
    if (!found) return;
    saveCreated(found.r, found.view ? tripSummary(found.view, pretty).title : newTitle, 'ticket', t.dupTrip);
    setFound(null); setPnr(''); setText(''); setSms(false);
    if (to) navigate(to);
  }
  const openTrain = () => {
    setFailed(''); setErr(''); setTrain(true);
    setTimeout(() => trainRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };
  const s = shellText(lang);
  return (<>
    <section className="card add home-pnr" aria-labelledby="add-tickets-h" aria-busy={!!busy}>
      <div className="pnr-head">
        <h2 id="add-tickets-h">{h.pnrTitle}</h2>
        <p className="muted small">{h.pnrSub}</p>
      </div>
      <form className="pnr-row" onSubmit={(e) => { e.preventDefault(); if (pnr.trim()) create('pnr', { text: pnr }, pnr); }}>
        <label className="pnr-field">
          <Icon name="ticket" size={20} />
          <span className="sr-only">{h.pnrLabel}</span>
          <input name="pnr" inputMode="numeric" autoComplete="off" enterKeyHint="search" placeholder={h.pnrPh} value={pnr} onChange={(e) => setPnr(e.target.value)} />
        </label>
        <button className="pnr-go" type="submit" aria-label={h.findPnr} title={h.findPnr} disabled={!!busy || !pnr.trim()}>
          {busy === 'pnr' ? <span className="spin" aria-hidden="true" /> : <Icon name="search" size={20} />}
        </button>
      </form>
      <div className="pnr-more">
        <label className={`pnr-opt file ${busy === 'photo' ? 'busy' : ''}`} title={t.photoHint}>
          <Icon name="image" size={18} />{busy === 'photo' ? t.photoReading : h.scanImage}
          <input type="file" accept="image/*,application/pdf" disabled={!!busy} onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = '';
            const pdf = !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
            if (f) run('photo', async () => made(await api.create({ image: pdf ? await readPdf(f) : await shrinkImage(f), lang })));
          }} />
        </label>
        <button type="button" className="pnr-opt" aria-expanded={sms} onClick={() => { setSms(!sms); setErr(''); }}><Icon name="message" size={18} />{h.pasteSms}</button>
        <button type="button" className="pnr-opt by-number-opt" aria-expanded={train} aria-controls="by-number" onClick={() => (train ? setTrain(false) : openTrain())}><Icon name="hash" size={18} />{h.byNumberOpt}</button>
      </div>
      {sms && <div className="sms-box">
        <p className="muted small">{t.pasteHint}</p>
        <textarea aria-label={t.paste} value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="PNR: 24xxxxxx91, Trn: 12xxx, DOJ: 24-12-26 …" />
        <button className="primary wide" disabled={!!busy || !text.trim()} onClick={() => create('sms', { text }, text)}>{busy === 'sms' ? '…' : t.addTrip}</button>
      </div>}
      {err && <p className="error" role="alert">{err}</p>}
      <TicketSheet found={found} failed={failed} t={t} lang={lang} closeLabel={s.close} onLeave={leave} onFailedClose={() => setFailed('')} onByNumber={openTrain} />
    </section>
    {train && <section className="card add-train" id="by-number" ref={trainRef} aria-labelledby="by-number-h">
      <h2 id="by-number-h"><Icon name="hash" size={19} />{h.byNumberTitle}</h2>
      <p className="muted small">{t.trainHint}</p>
      {kept && <div className="banner note pnr-kept"><Icon name="info" size={18} /><span>{t.pnrKept(maskPnr(kept))}</span>
        <button type="button" className="link small pnr-drop" onClick={dropKept}>{t.pnrDrop}</button></div>}
      <TrainForm t={t} lang={lang} busy={busy === 'train'} onSubmit={(x, from, to) => run('train', async () => {
        const r = await api.create({ trains: [kept ? { ...x, pnr: kept } : x], lang });
        clearPnr(); setKept(undefined);
        opened(r, `${pretty(from.name, from.code)} → ${pretty(to.name, to.code)}`, 'train', t.dupTrip);
      })} />
    </section>}
    {search}
  </>);
}

const dayMonth = (ms: number, lang: Lang) => new Date(ms).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * "Ticket found" (Figma): route, train, date, times, PNR ending, an Edit link, then "Changing trains at <station>?" with
 * Add connecting train and Done. A PNR that could not be checked: the same sheet with its message and "Add the train by
 * number" (never a dead end). Booking status and coach/seat are not in the trip view, so they are not shown.
 */
function TicketSheet({ found, failed, t, lang, closeLabel, onLeave, onFailedClose, onByNumber }: {
  found: Found | null; failed: string; t: Dict; lang: Lang; closeLabel: string; onLeave: (to?: string) => void; onFailedClose: () => void; onByNumber: () => void;
}) {
  const h = homeText(lang);
  if (failed) return (
    <BottomSheet open onClose={onFailedClose} labelledBy="tf-title" closeLabel={closeLabel} className="ticket-sheet">
      <div className="tf-head"><span className="tf-ic warn"><Icon name="warn" size={22} /></span><h2 id="tf-title">{h.lookupFailed}</h2></div>
      <p className="error" role="alert">{failed}</p>
      <p className="muted small">{h.lookupSub}</p>
      <div className="sheet-actions"><button className="primary wide by-number" onClick={onByNumber}><Icon name="hash" size={17} />{t.pnrByNumber}<Icon name="arrow" size={17} /></button></div>
    </BottomSheet>
  );
  if (!found) return null;
  const tok = found.r.token, v = found.view;
  const a = v?.legs[0], z = v?.legs[v.legs.length - 1];
  const more = found.r.trips?.length ?? 1;
  return (
    <BottomSheet open onClose={() => onLeave()} labelledBy="tf-title" closeLabel={closeLabel} className="ticket-sheet">
      <div className="tf-head">
        <span className="tf-ic"><Icon name="checkCircle" size={22} /></span><h2 id="tf-title">{h.ticketFound}</h2>
        <button type="button" className="link tf-edit" onClick={() => onLeave(`/t/${tok}?tab=tickets`)}><Icon name="edit" size={16} />{h.edit}</button>
      </div>
      {v === undefined && <p className="muted small">{h.loadingTrip}</p>}
      {a && z && <div className="tf-trip">
        <h3 className="tf-route">{short(a.fromName, a.from)} → {short(z.toName, z.to)}</h3>
        {v!.legs.map((l) => (
          <div className="tf-leg" key={l.id}>
            <p className="muted">{l.trainNo}{l.trainName ? ` ${l.trainName}` : ''} · {dayMonth(l.schedDep, lang)}</p>
            <p className="tf-times">{time(l.schedDep, lang)} – {time(l.schedArr, lang)}{v!.legs.length > 1 ? <span className="muted"> · {short(l.fromName, l.from)} → {short(l.toName, l.to)}</span> : null}</p>
          </div>
        ))}
        {(a.pnrPending || a.pnr) && <p className={`tf-status ${a.pnrPending ? 'pending' : ''}`}>{a.pnrPending ? h.pnrUnchecked : h.pnrEnding(/\d{2}$/.exec(a.pnr ?? '')?.[0] ?? '••')}</p>}
        {v!.demo && <p className="small muted">{t.demoTag}</p>}
      </div>}
      {more > 1 && <p className="small muted">{h.savedTrips(more)}</p>}
      <hr className="tf-rule" />
      <h3 className="tf-q">{h.changingAt(z ? short(z.toName, z.to) : '…')}</h3>
      <p className="muted small">{h.changingSub}</p>
      <div className="sheet-actions tf-actions">
        <button type="button" className="ghost wide tf-btn" onClick={() => onLeave(`/t/${tok}?new=1`)}><Icon name="plus" size={18} /><span>{h.addConnecting}</span><Icon name="arrow" size={18} /></button>
        <button type="button" className="primary wide tf-btn" onClick={() => onLeave(`/t/${tok}`)}><Icon name="checkCircle" size={18} /><span>{h.done}</span><Icon name="arrow" size={18} /></button>
      </div>
    </BottomSheet>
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
