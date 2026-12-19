/**
 * Trip screen, Tickets tab: each ticket (PNR ending, status), then "Add another ticket" (PNR) and "Add connecting train"
 * (train number), each in a bottom sheet with the same form as after a new ticket (AddMore, moved here from Live.tsx).
 */
import { useRef, useState } from 'react';
import { api, forgetTrip, TripView, tripsAdded } from './api';
import { istYmd, pretty } from './flow';
import { Dict, errText, Lang, dayTime } from './i18n';
import { tripScreenText } from './i18n-tripscreen';
import { Icon } from './Icon';
import { TrainForm } from './Tickets';
import { maskPnr, offersTrainNo, pnrForMask } from './pendingPnr';
import { BottomSheet } from './BottomSheet';

export function TripTickets({ view, t, lang, onAdded }: { view: TripView; t: Dict; lang: Lang; onAdded: (warning: string) => void }) {
  const x = tripScreenText(lang);
  const [sheet, setSheet] = useState<'pnr' | 'number' | null>(null);
  return (
    <div className="trip-tickets">
      {view.legs.map((l, i) => (
        <article key={l.id} className="card ticket-card" data-train={l.trainNo}>
          <div className="tc-head">
            <span className="tc-ic"><Icon name="ticket" size={20} /></span>
            <div className="tc-id"><small className="over">{x.ticketN(i + 1)} · {l.trainNo}</small><h3>{pretty(l.trainName, l.trainNo)}</h3></div>
            <span className={`tc-chip ${l.pnr && !l.pnrPending ? 'green' : 'cream'}`}>{l.pnr ? (l.pnrPending ? x.pnrPending : x.pnrChecked) : x.noPnr}</span>
          </div>
          <p className="tc-route"><b>{pretty(l.fromName, l.from)}</b><Icon name="arrow" size={14} /><b>{pretty(l.toName, l.to)}</b></p>
          <p className="small muted">{dayTime(l.schedDep, lang)} → {dayTime(l.schedArr, lang)}</p>
          {l.pnr && <p className="small tc-pnr">{x.pnrEnding('••' + l.pnr.replace(/\D/g, '').slice(-2))}</p>}
          {l.pnr && <p className="small muted">{x.seatNote}</p>}
        </article>
      ))}
      <button className="card tool-add" onClick={() => setSheet('pnr')}><span className="tc-ic"><Icon name="plus" size={20} /></span><span className="tool-txt"><b>{x.addTicket}</b><span>{x.addTicketSub}</span></span><Icon name="chevron" size={18} /></button>
      <button className="card tool-add" onClick={() => setSheet('number')}><span className="tc-ic"><Icon name="transfer" size={20} /></span><span className="tool-txt"><b>{x.addConnecting}</b><span>{x.addConnectingSub}</span></span><Icon name="chevron" size={18} /></button>
      <BottomSheet open={!!sheet} onClose={() => setSheet(null)} labelledBy="add-sheet-h" closeLabel={lang === 'hi' ? 'बंद करें' : 'Close'}>
        <h2 id="add-sheet-h">{sheet === 'number' ? x.addConnectingTitle : x.addTicketTitle}</h2>
        {sheet && <AddMore key={sheet} view={view} t={t} lang={lang} start={sheet} onAdded={(m) => { setSheet(null); onAdded(m); }} onDone={() => setSheet(null)} />}
      </BottomSheet>
    </div>
  );
}

/** The server's notes when the added train is already in the trip (trips.ts ALREADY_IN_TRIP, TICKET_ADDED). */
const IN_TRIP_EN = 'This train is already in this trip.';
const TICKET_ADDED_EN = 'This train is already in this trip. Its ticket was added.';

/** After a new ticket: is this the whole trip? Add the next train by PNR, or by train number (new trip merged into this one). */
export function AddMore({ view, t, lang, onAdded, onDone, start }: { view: TripView; t: Dict; lang: Lang; onAdded: (warning: string) => void; onDone: () => void; start?: 'pnr' | 'number' }) {
  const [adding, setAdding] = useState(!!start);
  const [byNumber, setByNumber] = useState(start ? start === 'number' : !view.legs.some((l) => l.pnr));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  // the PNR could not be checked: offer the train-number form, and send the PNR with the train (checked again later)
  const [offer, setOffer] = useState(false);
  const [kept, setKept] = useState<string | undefined>();
  const inFlight = useRef(false); // a second tap before the first answer does nothing (before any early return: hooks)
  const last = view.legs[view.legs.length - 1];
  if (!adding) return (
    <section className="card accent"><h3>{t.whole}</h3><p className="muted">{t.wholeSub}</p>
      <button className="secondary wide" onClick={onDone}>{t.yesWhole}</button>
      <button className="primary wide" onClick={() => setAdding(true)}>{t.change}<Icon name="plus" size={17} /></button></section>
  );
  async function run(fn: () => Promise<string>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setMsg('');
    setOffer(false);
    try { const m = await fn(); setText(''); setAdding(false); setKept(undefined); onAdded(m); }
    catch (e: any) {
      setMsg(errText(e, lang));
      if (offersTrainNo(e?.code)) { setOffer(true); const p = pnrForMask(text, e?.params?.pnr); if (p) setKept(p); }
    } finally { inFlight.current = false; setBusy(false); }
  }
  // the server's English note, in the app's language
  const words = (w: string[]) => w.map((x) => (x === IN_TRIP_EN ? t.inThisTrip : x === TICKET_ADDED_EN ? t.ticketAdded : x)).join(' ');
  return (
    <section className={start ? 'add-more in-sheet' : 'card accent'}>{!start && <h3>{t.addNext}</h3>}
      {byNumber && kept && <div className="banner note pnr-kept"><Icon name="info" size={18} /><span>{t.pnrKept(maskPnr(kept))}</span>
        <button type="button" className="link small pnr-drop" onClick={() => setKept(undefined)}>{t.pnrDrop}</button></div>}
      {byNumber ? (
        <TrainForm t={t} lang={lang} busy={busy} initial={{ date: last ? istYmd(last.schedArr) : undefined, from: last ? { code: last.to, name: last.toName ?? last.to } : null }}
          onSubmit={(x) => run(async () => {
            const c = await api.create({ trains: [kept ? { ...x, pnr: kept } : x], lang });
            if (c.token === view.token) return t.inThisTrip; // this trip is exactly that train already (a kept PNR is attached to it)
            let m;
            try { m = await api.merge(view.token, c.token); } // the new train joins this trip
            catch (e) { tripsAdded(c, `${pretty(x.from)} → ${pretty(x.to)}`, 'train'); throw e; } // keep it as its own trip in My trips
            forgetTrip(c.token);
            return words(m.warnings);
          })} />
      ) : <>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="PNR …" />
        <button className="primary wide" disabled={busy || !text.trim()} onClick={() => run(async () => words((await api.addLegs(view.token, text)).warnings))}>{busy ? '…' : t.addNext}</button>
      </>}
      <button className="link small" onClick={() => { if (byNumber) setKept(undefined); setByNumber(!byNumber); setMsg(''); setOffer(false); }}>{byNumber ? t.orByPnr : t.orByNumber}</button>
      {msg && <p className="small" role="alert">{msg}</p>}
      {offer && !byNumber && <button className="secondary wide by-number" onClick={() => { setByNumber(true); setMsg(''); setOffer(false); }}><Icon name="hash" size={16} />{t.pnrByNumber}</button>}
    </section>
  );
}
