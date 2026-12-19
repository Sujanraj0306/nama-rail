import { useEffect, useState } from 'react';
import { api } from './api';
import { checkedText, pretty, seatText } from './flow';
import { dayTime, Dict, Lang, noteText, time } from './i18n';
import { Icon } from './Icon';
import { navigate } from './nav';
import { StayTab } from './StayTab';
import { mergeHotels, stayPending } from './stay';

const POLL_MS = 5000, POLL_MAX = 36; // ask about the hotels and rooms for up to 3 minutes

/** Plan B at a change station: continue, go back, stay the night, refund. `?i=` picks the change (default: the first at risk), `?tab=` the tab. */
export function Recovery({ token, t, lang }: { token: string; t: Dict; lang: Lang }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  // `?tab=refund` (the trip screen's "Claim refund (TDR)") opens that tab directly
  const [tab, setTab] = useState<'on' | 'back' | 'stay' | 'refund'>(() => { const q = new URLSearchParams(location.search).get('tab'); return q === 'back' || q === 'stay' || q === 'refund' ? q : 'on'; });
  const [, force] = useState(0);
  useEffect(() => {
    const i = new URLSearchParams(location.search).get('i');
    api.recovery(token, i !== null && /^\d+$/.test(i) ? Number(i) : undefined, lang).then((x) => setR({ ...x, fetchedAt: Date.now() })).catch((e) => setErr(e.message));
    const h = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(h);
  }, [token, lang]); // a language switch asks again: the plan B text comes in that language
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
  const back = <button className="link" onClick={() => navigate(`/t/${token}`)}><Icon name="back" size={16} />{t.back}</button>;
  if (err) return <main className="recovery">{back}<p className="error">{err}</p></main>;
  if (!r) return <main className="recovery"><div className="skeleton" /></main>;
  if (r.none) return <main className="recovery">{back}<p className="card slim">{t.allOnTrack}</p></main>;
  const tripNow = (r.now ?? Date.now()) + (Date.now() - r.fetchedAt) * (r.speed ?? 1);
  const left = r.refund.deadline ? Math.max(0, Math.min(3 * 3.6e6, r.refund.deadline - tripNow)) : 0;
  // the 3 hours start when the first train arrives: until then say when, instead of a clock stuck at 3:00:00
  const notYet = !!r.refund.deadline && r.refund.deadline - tripNow > 3 * 3.6e6;
  const tm = (x: number) => time(x, lang);
  const hms = (ms: number) => `${Math.floor(ms / 3.6e6)}:${String(Math.floor((ms % 3.6e6) / 6e4)).padStart(2, '0')}:${String(Math.floor((ms % 6e4) / 1000)).padStart(2, '0')}`;
  const Train = ({ o }: { o: any }) => (
    <div className="card slim">
      <div className="row"><b>{tm(o.dep)} · {o.trainName}</b>{o.trainNo === 'SAMPLE' ? <span className="pill">{t.sample}</span> : <span className="muted small">{o.trainNo}</span>}</div>
      <div className="small muted">{pretty(o.fromName, o.from)} → {pretty(o.toName, o.to)} · {t.arrives} {dayTime(o.arr, lang)}</div>
      {o.fares && <div className="fares">{Object.entries(o.fares).map(([k, v]) => <span key={k} className="fare">{k} ₹{String(v)}{o.seats?.[k] ? ` · ${seatText(o.seats[k], lang)}` : ''}</span>)}</div>}
    </div>
  );
  // honest source line: any note (nothing found, source down), and when the listed trains were checked (not shown with no trains)
  const source = (
    <>
      {r.note && <div className="banner note"><Icon name="info" size={18} /><span>{noteText(r.noteCode && `rec${r.noteCode[0].toUpperCase()}${r.noteCode.slice(1)}`, r.note, lang)}</span></div>}
      {r.checkedAt && !r.sample && (r.onward.length > 0 || r.back.length > 0) && <p className="src"><span className="dot" />{checkedText(r.checkedAt, Date.now(), tm, lang)}</p>}
    </>
  );
  return (
    <main className="recovery">
      {back}
      <h2>{lang === 'hi' ? `${pretty(r.atName, r.at)} पर आपके विकल्प` : `Your options at ${pretty(r.atName, r.at)}`}</h2>
      {r.sample && <div className="badge">{t.demoBadge}</div>}
      {r.summary && <p className="card slim planb">{r.summary}</p>}
      <div className="tabs">
        {([['on', 'train', t.continue], ['back', 'undo', t.goBack], ['stay', 'bed', t.stay], ['refund', 'rupee', t.refund]] as const).map(([k, ic, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><Icon name={ic} size={16} />{l}</button>)}
      </div>
      {tab === 'on' && <>
        <p className="small card slim"><b>{t.leaveToday}:</b> {t.todayRule || r.todayRule}<br /><b>{t.leaveTomorrow}:</b> {t.tatkal || r.tatkal}</p>
        {source}
        {r.onward.length ? r.onward.map((o: any, i: number) => <Train key={i} o={o} />) : !r.note && <p className="muted">{t.noOnward}</p>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener noreferrer">{t.book}<Icon name="external" size={15} /></a>
      </>}
      {tab === 'back' && <>
        {source}
        {r.back.length ? r.back.map((o: any, i: number) => <Train key={i} o={o} />) : <p className="muted">{t.noBack}</p>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener noreferrer">{t.book}<Icon name="external" size={15} /></a></>}
      {tab === 'stay' && <StayTab stay={r.stay} at={r.at} atName={pretty(r.atName, r.at)} slow={slow} t={t} lang={lang} />}
      {tab === 'refund' && <>
        <section className="card center"><small className="over">{t.fileWithin}</small>
          {notYet ? <div className="countdown later">{t.refundStarts(pretty(r.atName, r.at), tm(r.refund.deadline - 3 * 3.6e6))}</div> : <div className="countdown">{hms(left)}</div>}
          <small className="muted">{t.refundFrom}</small></section>
        <ol className="card">{(lang === 'hi' && r.refund.trainNo ? t.refundSteps(r.refund.trainNo) : r.refund.steps).map((s: string) => <li key={s}>{s}</li>)}</ol>
        <p className="small card slim">{t.refundLinkNote}</p>
        <a className="primary btn" href={r.refund.url} target="_blank" rel="noopener noreferrer">{t.tdrBtn}<Icon name="external" size={15} /></a>
      </>}
    </main>
  );
}
