import { type ReactNode, useEffect, useState } from 'react';
import { api } from './api';
import { checkedText, istYmd, pretty, seatText } from './flow';
import { dayTime, Dict, Lang, noteText, time } from './i18n';
import { Icon } from './Icon';
import { navigate } from './nav';
import { RetiringCard, StayTab } from './StayTab';
import { mergeHotels, seatTone, stayPending } from './stay';
import { Loader } from './Loader';
import { tripScreenText } from './i18n-tripscreen';

const POLL_MS = 5000, POLL_MAX = 36; // ask about the hotels and rooms for up to 3 minutes

/** Plan B at a change station, its own page (/t/<token>/recovery): `?i=` picks the change (default: the first at risk), `?tab=` the tab. */
export function Recovery({ token, t, lang }: { token: string; t: Dict; lang: Lang }) {
  const q = new URLSearchParams(location.search), i = q.get('i'), tb = q.get('tab');
  return <RecoveryContent token={token} t={t} lang={lang} index={i !== null && /^\d+$/.test(i) ? Number(i) : undefined} initialTab={tb === 'back' || tb === 'stay' || tb === 'refund' ? tb : 'on'} />;
}

type RecTab = 'on' | 'back' | 'stay' | 'refund';
/**
 * Continue, go back, stay the night, refund: the page above, and the trip screen's "Travel options" tab (`embedded`: no
 * Back link and no page wrapper). Continue and go back list only trains leaving 30 min from now or later (the server's
 * rule, kept on the phone's clock too); none left today says so, with the stay options (station retiring room first).
 */
export function RecoveryContent({ token, t, lang, index, initialTab = 'on', embedded }: { token: string; t: Dict; lang: Lang; index?: number; initialTab?: RecTab; embedded?: boolean }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  // `?tab=refund` (the trip screen's "Claim refund (TDR)") opens that tab directly
  const [tab, setTab] = useState<RecTab>(initialTab);
  const [, force] = useState(0);
  useEffect(() => {
    api.recovery(token, index, lang).then((x) => setR({ ...x, fetchedAt: Date.now() })).catch((e) => setErr(e.message));
    const h = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(h);
  }, [token, lang, index]); // a language switch asks again: the plan B text comes in that language
  // Hotels and rooms online for a new station are looked up in the background (up to a minute or two): while the stay
  // tab is open, ask again until both arrive, for up to 3 minutes; then the tab says it is taking long and points to
  // the station buttons. Polls never ask Google (google=0): it was asked once, when this screen opened.
  const [slow, setSlow] = useState(false);
  const pending = stayPending(r?.stay);
  const polling = pending && tab === 'stay';
  useEffect(() => {
    if (!polling) return;
    let n = 0;
    const ask = () => api.hotels(r.at, r.stay.night ?? Date.now(), { google: false }).then((h) => setR((x: any) => ({ ...x, stay: mergeHotels(x.stay ?? {}, h) }))).catch(() => {});
    const i = setInterval(() => {
      if (++n > POLL_MAX) { clearInterval(i); setSlow(true); return; }
      ask();
    }, POLL_MS);
    return () => clearInterval(i);
  }, [polling]);
  const back = embedded ? null : <button className="link" onClick={() => navigate(`/t/${token}`)}><Icon name="back" size={16} />{t.back}</button>;
  // a plain function, not a component: the 1 s clock re-render must not remount the tabs (the stay list keeps its state)
  const wrap = (children: ReactNode) => (embedded ? <div className="recovery embedded">{children}</div> : <main className="recovery">{children}</main>);
  if (err) return wrap(<>{back}<p className="error">{err}</p></>);
  if (!r) return wrap(<Loader label={lang === 'hi' ? 'लोड हो रहा है…' : 'Loading…'} />);
  if (r.none) return wrap(<>{back}<p className="card slim">{t.allOnTrack}</p></>);
  const x = tripScreenText(lang);
  const tripNow = (r.now ?? Date.now()) + (Date.now() - r.fetchedAt) * (r.speed ?? 1);
  // one train (r.single): the TDR is filed before the train actually leaves (deadline = its expected departure)
  const single = !!r.single;
  const left = r.refund.deadline ? Math.max(0, single ? r.refund.deadline - tripNow : Math.min(3 * 3.6e6, r.refund.deadline - tripNow)) : 0;
  // the 3 hours start when the first train arrives: until then say when, instead of a clock stuck at 3:00:00
  const notYet = !single && !!r.refund.deadline && r.refund.deadline - tripNow > 3 * 3.6e6;
  const hmsLong = (ms: number) => ms >= 24 * 3.6e6 ? dayTime(r.refund.deadline, lang) : hms(ms);
  const tm = (x: number) => time(x, lang);
  const hms = (ms: number) => `${Math.floor(ms / 3.6e6)}:${String(Math.floor((ms % 3.6e6) / 6e4)).padStart(2, '0')}:${String(Math.floor((ms % 6e4) / 1000)).padStart(2, '0')}`;
  const Train = ({ o }: { o: any }) => (
    <div className="card slim">
      <div className="row"><b>{tm(o.dep)} · {o.trainName}</b>{o.trainNo === 'SAMPLE' ? <span className="pill">{t.sample}</span> : <span className="muted small">{o.trainNo}</span>}</div>
      <div className="small muted">{pretty(o.fromName, o.from)} → {pretty(o.toName, o.to)} · {t.arrives} {dayTime(o.arr, lang)}</div>
      {(o.fares || o.seats) && <div className="fares">{[...new Set([...Object.keys(o.fares ?? {}), ...Object.keys(o.seats ?? {})])].map((k) => {
        const st = o.seats?.[k], tone = seatTone(st);
        return <span key={k} className={`fare seat-${tone}`}><b>{k}</b>{o.fares?.[k] ? ` ₹${String(o.fares[k])}` : ''}<span className="seat-s"> · {st ? seatText(st, lang) : x.checkSeats}</span></span>;
      })}</div>}
    </div>
  );
  // honest source line: any note (nothing found, source down), and when the listed trains were checked (not shown with no trains)
  const source = (
    <>
      {r.note && <div className="banner note"><Icon name="info" size={18} /><span>{noteText(r.noteCode && `rec${r.noteCode[0].toUpperCase()}${r.noteCode.slice(1)}`, r.note, lang)}</span></div>}
      {r.checkedAt && !r.sample && (r.onward.length > 0 || r.back.length > 0) && <p className="src"><span className="dot" />{checkedText(r.checkedAt, Date.now(), tm, lang)}</p>}
    </>
  );
  // real trips: only trains leaving 30 min from now or later (the screen may stay open); the demo's sample list as sent
  const reachable = (list: any[]) => (r.sample ? list : list.filter((o) => o.dep >= tripNow + 30 * 60_000));
  const today = istYmd(tripNow);
  const onward = reachable(r.onward), backList = reachable(r.back);
  const noneToday = (list: any[]) => !r.sample && !list.some((o) => istYmd(o.dep) === today);
  // trains of a later day under their own heading
  const listed = (list: any[]) => list.map((o: any, i: number) => (
    <div key={i}>{!r.sample && istYmd(o.dep) !== today && (i === 0 || istYmd(list[i - 1].dep) === today) && <h4 className="rec-day">{x.tomorrowTrains}</h4>}<Train o={o} /></div>
  ));
  const stayBtn = <button className="secondary wide" onClick={() => setTab('stay')}><Icon name="bed" size={16} />{x.bookStay}</button>;
  return wrap(
    <>
      {back}
      <h2>{single && r.refund.trainNo ? t.optionsTrain(r.refund.trainNo) : lang === 'hi' ? `${pretty(r.atName, r.at)} पर आपके विकल्प` : `Your options at ${pretty(r.atName, r.at)}`}</h2>
      {r.sample && !embedded && <div className="badge">{t.demoBadge}</div>}{/* the trip screen already shows it */}
      {r.summary && <p className="card slim planb">{r.summary}</p>}
      <div className="tabs rec-tabs">
        {([['on', 'train', t.continue], ['back', 'undo', t.goBack], ['stay', 'bed', t.stay], ['refund', 'rupee', t.refund]] as const).filter(([k]) => !(single && k === 'back')).map(([k, ic, l]) => <button key={k} className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}><Icon name={ic} size={16} />{l}</button>)}
      </div>
      {/* the station retiring room, always under the tab row (the Stay tab opens with the same card) */}
      {tab !== 'stay' && <RetiringCard stay={r.stay} atName={pretty(r.atName, r.at)} t={t} lang={lang} />}
      {(tab === 'on' || tab === 'back') && <p className="small muted seat-legend"><span className="sdot ok" /><span className="sdot wait" /><span className="sdot none" />{x.seatsLegend}</p>}
      {tab === 'on' && <>
        <p className="small card slim"><b>{t.leaveToday}:</b> {t.todayRule || r.todayRule}<br /><b>{t.leaveTomorrow}:</b> {t.tatkal || r.tatkal}</p>
        {source}
        {!r.sample && r.noteCode !== 'onBoard' && <p className="small muted rec-from">{x.fromNow}</p>}
        {r.noteCode !== 'onBoard' && noneToday(onward) && <p className="card slim rec-none" role="status"><Icon name="info" size={16} /> {x.noMoreOn}</p>}
        {onward.length ? listed(onward) : !r.note && r.sample && <p className="muted">{t.noOnward}</p>}
        {r.noteCode !== 'onBoard' && noneToday(onward) && !single && stayBtn}
        {single && r.noteCode === 'onBoard' && <button className="secondary wide" onClick={() => setTab('stay')}><Icon name="bed" size={16} />{t.stay}</button>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener noreferrer">{t.book}<Icon name="external" size={15} /></a>
      </>}
      {tab === 'back' && <>
        {source}
        {noneToday(backList) && <><p className="card slim rec-none" role="status"><Icon name="info" size={16} /> {x.noMoreBack}</p>{stayBtn}</>}
        {backList.length ? listed(backList) : r.sample && <p className="muted">{t.noBack}</p>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener noreferrer">{t.book}<Icon name="external" size={15} /></a></>}
      {tab === 'stay' && <StayTab stay={r.stay} at={r.at} atName={pretty(r.atName, r.at)} slow={slow} t={t} lang={lang} />}
      {tab === 'refund' && <>
        {single && r.refund.cancelled ? <section className="card center"><small className="over">{t.trainCancelledOver}</small><div className="countdown later">{t.refundAuto}</div></section>
        : single ? <section className="card center"><small className="over">{t.fileBeforeDep}</small>
          {left > 0 ? <div className="countdown">{hmsLong(left)}</div> : <div className="countdown later">{t.refundClosed}</div>}
          <small className="muted">{t.refundFromTrain}</small></section>
        : <section className="card center"><small className="over">{t.fileWithin}</small>
          {notYet ? <div className="countdown later">{t.refundStarts(pretty(r.atName, r.at), tm(r.refund.deadline - 3 * 3.6e6))}</div> : <div className="countdown">{hms(left)}</div>}
          <small className="muted">{t.refundFrom}</small></section>}
        <ol className="card">{(lang === 'hi' && r.refund.trainNo ? (single ? (r.refund.cancelled ? t.refundStepsCancelled : t.refundStepsTrain) : t.refundSteps)(r.refund.trainNo) : r.refund.steps).map((s: string) => <li key={s}>{s}</li>)}</ol>
        <p className="small card slim">{r.refund.cancelled ? t.refundAutoNote : single ? t.refundTrainNote : t.refundLinkNote}</p>
        {!r.refund.cancelled && <a className="primary btn" href={r.refund.url} target="_blank" rel="noopener noreferrer">{t.tdrBtn}<Icon name="external" size={15} /></a>}
      </>}
    </>
  );
}
