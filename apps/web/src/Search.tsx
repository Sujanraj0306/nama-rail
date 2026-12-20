import { useEffect, useRef, useState } from 'react';
import { api, Option, Route, SearchResult, Station } from './api';
import { addDays, checkedText, dayDiff, departed, dur, impossibleChange, istYmd, offerChanges, pretty, rupees, seatText, short, trainsFor } from './flow';
import { transferChip } from './transfer';
import { Dict, errText, Lang, LEVEL_UI, noteText, time } from './i18n';
import { Icon } from './Icon';
import { ConfirmSheet } from './BottomSheet';
import { StationInput } from './StationInput';
import { opened } from './Tickets';
import { Loader } from './Loader';
import { shellText } from './i18n-shell';

const CLASSES = ['SL', '3A', '2A'] as const;
interface Query { from: Station | null; to: Station | null; date: string; pax: number; cls: string }
/** a result with the query that made it (the 'one change' button asks again for the same trip) */
type Res = SearchResult & { pax: number; cls: string; date: string; from?: string; to?: string; changesAsked?: boolean };
const SAVED = 'nama:search';

/** Search trains: From / To / Date / Passengers / Class, then direct trains and routes with one change. */
export function Search({ t, lang, onClose }: { t: Dict; lang: Lang; onClose?: () => void }) {
  const today = istYmd(Date.now());
  const saved = (() => { try { const s = JSON.parse(sessionStorage.getItem(SAVED) ?? 'null'); return s && s.q.date >= today ? s : null; } catch { return null; } })();
  const [q, setQ] = useState<Query>(saved?.q ?? { from: null, to: null, date: today, pax: 1, cls: 'SL' });
  const [res, setRes] = useState<Res | null>(saved?.res ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (p: Partial<Query>) => setQ((x) => ({ ...x, ...p }));

  /** close the results and start again: empty form, nothing kept for the next visit */
  function clear() {
    setRes(null); setErr(''); setQ({ from: null, to: null, date: today, pax: 1, cls: 'SL' });
    try { sessionStorage.removeItem(SAVED); } catch {}
  }
  async function go() {
    if (!q.from || !q.to) { setErr(t.pickStation); return; }
    setBusy(true); setErr('');
    try {
      const r = await api.search({ from: q.from.code, to: q.to.code, date: q.date, pax: q.pax, cls: q.cls });
      const full: Res = { ...r, pax: q.pax, cls: q.cls, date: q.date, from: q.from.code, to: q.to.code };
      setRes(full);
      sessionStorage.setItem(SAVED, JSON.stringify({ q, res: full }));
      setTimeout(() => document.getElementById('results')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) { setErr(errText(e, lang)); setRes(null); } finally { setBusy(false); }
  }
  /** the same search again, now with routes that change trains once (the server skips them when 3+ direct trains run) */
  async function withChanges(prev: Res) {
    if (!prev.from || !prev.to) return;
    const r = await api.search({ from: prev.from, to: prev.to, date: prev.date, pax: prev.pax, cls: prev.cls, changes: true });
    const full: Res = { ...r, pax: prev.pax, cls: prev.cls, date: prev.date, from: prev.from, to: prev.to, changesAsked: true };
    setRes(full);
    sessionStorage.setItem(SAVED, JSON.stringify({ q, res: full }));
    setTimeout(() => document.getElementById('one-change')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }

  return (
    <>
      <section className="card search">
        <div className="search-head"><div><h2><Icon name="search" size={19} />{t.searchTitle}</h2><p className="muted small">{t.searchSub}</p></div>
          {onClose && <button type="button" className="sheet-x search-x" aria-label={shellText(lang).close} title={shellText(lang).close} onClick={() => { sessionStorage.removeItem(SAVED); onClose(); }}><Icon name="x" size={18} /></button>}</div>
        <div className="fromto">
          <StationInput name="from" label={t.from} value={q.from} onChange={(s) => set({ from: s })} placeholder={t.stationPh} empty={t.noStations} />
          <button type="button" className="swap" aria-label={t.swap} title={t.swap} onClick={() => set({ from: q.to, to: q.from })}><Icon name="swap" size={18} /></button>
          <StationInput name="to" label={t.to} value={q.to} onChange={(s) => set({ to: s })} placeholder={t.stationPh} empty={t.noStations} />
        </div>
        <div className="fields3">
          <label className="field"><span className="field-label">{t.date}</span>
            <input type="date" name="date" value={q.date} min={today} max={addDays(today, 120)} onChange={(e) => set({ date: e.target.value || today })} /></label>
          <div className="field"><span className="field-label" id="pax-l">{t.passengers}</span>
            <div className="stepper" role="group" aria-labelledby="pax-l">
              <button type="button" aria-label={t.fewer} disabled={q.pax <= 1} onClick={() => set({ pax: Math.max(1, q.pax - 1) })}><Icon name="minus" size={16} /></button>
              <output aria-live="polite">{q.pax}</output>
              <button type="button" aria-label={t.more} disabled={q.pax >= 20} onClick={() => set({ pax: Math.min(20, q.pax + 1) })}><Icon name="plus" size={16} /></button>
            </div></div>
        </div>
        <div className="field"><span className="field-label" id="cls-l">{t.cls}</span>
          <div className="seg" role="radiogroup" aria-labelledby="cls-l">
            {CLASSES.map((c) => <button type="button" key={c} role="radio" aria-checked={q.cls === c} className={q.cls === c ? 'on' : ''} onClick={() => set({ cls: c })}><b>{c}</b><small>{t.clsNames[c]}</small></button>)}
          </div></div>
        <button className="primary wide" disabled={busy} onClick={go}>{busy ? t.searching : t.searchBtn}{!busy && <Icon name="arrow" size={17} />}</button>
        {res && !busy && <button type="button" className="secondary wide search-clear" onClick={clear}><Icon name="x" size={16} />{lang === 'hi' ? 'खोज साफ़ करें' : 'Clear search'}</button>}
        {err && <p className="error" role="alert">{err}</p>}
      </section>
      {busy && <Loader label={t.searching} />}
      {res && !busy && <Results r={res} t={t} lang={lang} onChanges={() => withChanges(res)} />}
    </>
  );
}

function Results({ r, t, lang, onChanges }: { r: Res; t: Dict; lang: Lang; onChanges: () => Promise<void> }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState('');
  const inFlight = useRef(false);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 30_000); return () => clearInterval(i); }, []);
  const day = new Date(Date.parse(r.date + 'T12:00:00+05:30')).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  // a search for today: trains that already left are marked, cannot be tracked and go last
  const now = Date.now();
  const left = (opts: Option[]) => departed(opts, now);
  const sorted = [...r.direct].sort((a, b) => Number(left([a])) - Number(left([b])));
  const routes = [...r.oneChange].sort((a, b) => Number(left(a.legs)) - Number(left(b.legs)));
  const allGone = sorted.length + routes.length > 0 && sorted.every((o) => left([o])) && routes.every((x) => left(x.legs));
  const direct = all ? sorted : sorted.slice(0, 5);
  const oldDirect = r.source === 'live' && r.meta?.directSource === 'timetable2016' && r.direct.length > 0;
  // 2016 trains never look like current data: a warning first, the list folded away, a confirm before tracking them
  const allOld = r.source === 'timetable';
  const [showOld, setShowOld] = useState(false);
  const [confirm, setConfirm] = useState('');
  const oldCount = allOld ? r.direct.length + r.oneChange.length : oldDirect ? r.direct.length : 0;

  async function track(key: string, opts: Option[]) {
    if (busy || inFlight.current) return; // one at a time: a double tap makes no second trip
    inFlight.current = true;
    setBusy(key); setErr('');
    try {
      // a route stays one trip; what the server noticed (a change of stations, times it could not confirm) shows on the trip
      const c = await api.create({ trains: trainsFor(opts, r.cls, r.source), lang, ...(opts.length > 1 ? { route: true } : {}) });
      opened(c, `${pretty(opts[0].fromName, opts[0].from)} → ${pretty(opts[opts.length - 1].toName, opts[opts.length - 1].to)}`, 'search', t.dupTrip, false);
    } catch (e: any) { setErr(errText(e, lang)); } finally { inFlight.current = false; setBusy(''); }
  }
  const actions = (key: string, opts: Option[], bookUrl: string, old = allOld) => (<>
    <div className="opt-actions">
      <a className="btn secondary" href={bookUrl} target="_blank" rel="noopener">{t.book}<Icon name="external" size={15} /></a>
      {opts.every((o) => o.runsOnDate || o.runningDaysUnknown) && !left(opts) && confirm !== key &&
        <button className="primary" disabled={!!busy} onClick={() => (old ? setConfirm(key) : track(key, opts))}>{busy === key ? '…' : t.trackTrip}</button>}
    </div>
    {/* old (2016) times: asked in a bottom sheet inside this card */}
    <ConfirmSheet open={confirm === key} title={t.trackOld} text={t.confirmOld} yes={busy === key ? '…' : t.trackOld} no={t.cancelOld}
      busy={!!busy} onNo={() => setConfirm('')} onYes={() => { setConfirm(''); track(key, opts); }} />
  </>);

  async function askChanges() {
    setMore(true); setErr('');
    try { await onChanges(); } catch (e: any) { setErr(errText(e, lang)); } finally { setMore(false); }
  }
  // change places by name: where a route shows it, else the name the server sent, else the station code; a change by
  // road to a nearby town keeps the server's 'Coimbatore Jn → Mettupalayam'
  const placeName = (code: string, i: number) => {
    const sent = r.meta?.changePlaceNames?.[i];
    if (sent?.includes(' → ')) return short(sent, code);
    const rt = r.oneChange.find((x) => x.changeAt === code); return short(rt ? rt.legs[0].toName : sent, code);
  };
  const places = r.meta?.changesSearched && r.meta.changePlaces?.length ? [...new Set(r.meta.changePlaces.map(placeName))].join(', ') : '';
  const skipped = r.meta?.changesSearched === false && !r.oneChange.length;

  return (
    <section className="results" id="results" aria-live="polite">
      <div className="res-head">
        <h2>{t.resultsFor} {day}</h2>
        {/* 'Checked …' only next to live trains that came back, never next to the 2016 timetable or an empty list */}
        {r.source === 'live' && (r.direct.length > 0 || r.oneChange.length > 0) && <span className="small muted"><span className="dot" />{checkedText(r.checkedAt, Date.now(), (x) => time(x, lang), lang)}</span>}
      </div>
      {oldCount > 0 && (
        <div className="banner note live-down" role="alert">
          <Icon name="warn" size={18} />
          <div><b>{t.liveDown}</b><p className="small">{t.liveDownSub}</p>
            <button className="link" aria-expanded={showOld} onClick={() => setShowOld(!showOld)}>{showOld ? t.hideOld : t.showOld(oldCount)}<Icon name="down" size={15} /></button></div>
        </div>
      )}
      {r.note && !(allOld && r.noteCode === 'timetable2016') && <div className="banner note"><Icon name="info" size={18} /><span>{noteText(r.noteCode, r.note, lang)}</span></div>}
      {allGone && <div className="banner note"><Icon name="clock" size={18} /><span>{t.allDeparted}</span></div>}
      {err && <p className="error" role="alert">{err}</p>}

      {(showOld || !(allOld || oldDirect)) && <>
      <h3 className="over">{t.direct} · {r.direct.length}</h3>
      {/* the live direct search failed: the 2016 timetable's trains, tagged, or a plain "could not check" (never "none") */}
      {oldDirect && <p className="small muted">{t.directOld}</p>}
      {r.direct.length ? direct.map((o) => (
        <article className="card slim opt" key={`${o.trainNo}-${o.dep}`}>
          <TrainRow o={o} t={t} lang={lang} cls={r.cls} gone={left([o])} old={oldDirect} />
          <Price fare={o.fare && { total: o.fare.total, per: o.fare.perPerson }} pax={r.pax} known={r.source === 'live'} t={t} />
          {actions(`d${o.trainNo}${o.dep}`, [o], o.bookUrl, allOld || oldDirect)}
        </article>
      )) : <p className="muted small empty">{r.meta?.directFailed ? t.directFailed : t.noDirect}</p>}
      {r.direct.length > 5 && !all && <button className="link" onClick={() => setAll(true)}>{t.showAll(r.direct.length)}<Icon name="down" size={16} /></button>}
      </>}

      {/* two stations of one city: no one-change routes are looked for, so no such section */}
      {!r.meta?.sameCity && (showOld || !allOld) && <>
        <h3 className="over" id="one-change">{t.oneChange} · {r.oneChange.length}</h3>
        {routes.length ? routes.map((rt) => <RouteCard key={`${rt.legs[0].trainNo}-${rt.legs[1].trainNo}-${rt.legs[1].dep}`} rt={rt} r={r} t={t} lang={lang} actions={actions} gone={left(rt.legs)} />)
          : <p className="muted small empty">{skipped ? t.changesSkipped : t.noChange}</p>}
      </>}
      {places && <p className="small muted meta-line">{t.changesVia(places)}</p>}
      {offerChanges(r, !!r.changesAsked) && (
        <button className="secondary more-routes" disabled={more} onClick={askChanges}>
          {more ? <><span className="spin" aria-hidden="true" />{t.findingChanges}</> : <><Icon name="split" size={17} />{t.showChanges}</>}
        </button>
      )}
    </section>
  );
}

function RouteCard({ rt, r, t, lang, actions, gone }: { rt: Route; r: SearchResult & { pax: number; cls: string }; t: Dict; lang: Lang; actions: (k: string, o: Option[], url: string) => JSX.Element; gone?: boolean }) {
  const ui = LEVEL_UI[rt.level];
  const [a, b] = rt.legs;
  // the change place from the trains' own stations, each tidied like the train rows ('Chennai Egmore → Perambur')
  const place = `${short(a.toName, a.to)}${a.to !== b.from ? ` → ${short(b.fromName, b.from)}` : ''}`;
  // two cities (train 1 ends in one, train 2 starts in another): red, with the reason, never a level colour
  const chip = impossibleChange(rt) ? (
    <div className="change-chip impossible" role="note">
      <Icon name="warn" size={16} />
      <b>{t.diffCities}</b>
      <span className="why">{rt.reason || t.diffCitiesWhy(short(a.toName, a.to), short(b.fromName, b.from))}</span>
    </div>
  ) : (
    <div className="change-chip" style={{ color: ui.ink, background: ui.tint }}>
      <span className="dot" style={{ background: ui.color }} />
      <span><b>{lang === 'hi' ? `${place} पर बदलें` : `Change at ${place}`}</b> · {dur(rt.changeMin, lang)} {t.changeTime}{rt.transfer ? ` · ${transferChip(rt.transfer, t, lang)}` : ''} · {ui[lang]}</span>
    </div>
  );
  return (
    <article className="card slim opt route">
      <TrainRow o={rt.legs[0]} t={t} lang={lang} cls={r.cls} n={1} gone={gone} />
      {chip}
      <TrainRow o={rt.legs[1]} t={t} lang={lang} cls={r.cls} n={2} />
      <Price fare={rt.totalFare && rt.perPerson ? { total: rt.totalFare, per: rt.perPerson } : undefined} pax={r.pax} known={r.source === 'live'} t={t} />
      {!impossibleChange(rt) && actions(`r${rt.legs[0].trainNo}${rt.legs[1].trainNo}${rt.legs[1].dep}`, rt.legs, rt.legs[0].bookUrl)}
    </article>
  );
}

function TrainRow({ o, t, lang, cls, n, gone, old }: { o: Option; t: Dict; lang: Lang; cls: string; n?: number; gone?: boolean; old?: boolean }) {
  const plus = dayDiff(o.dep, o.arr);
  return (
    <div className="train-row">
      <div className="tr-name">{n && <span className="leg-n">{n}</span>}<span><b>{o.trainName || o.trainNo}</b> <span className="muted small">{o.trainNo}</span></span></div>
      <div className="tr-times">
        <div><strong>{time(o.dep)}</strong><small>{short(o.fromName, o.from)}</small></div>
        <div className="tr-dur"><small>{dur(o.durationMin, lang)}</small><span /></div>
        <div className="end"><strong>{time(o.arr)}{plus > 0 && <sup title={t.nextDay}>+{plus}</sup>}</strong><small>{short(o.toName, o.to)}</small></div>
      </div>
      <div className="tr-meta">
        {o.classes.map((c) => <span key={c} className={`cls ${c === cls ? 'on' : ''}`}>{c}</span>)}
        {gone && <span className="flag bad">{t.departed}</span>}
        {old && <span className="flag">{t.schedSrc.timetable2016}</span>}
        {!o.runsOnDate && (o.runningDaysUnknown ? <span className="flag">{t.daysUnknown}</span> : <span className="flag bad">{t.notRunning}</span>)}
        {o.classes.length > 0 && !o.classes.includes(cls) && <span className="flag bad">{t.noClass(cls)}</span>}
        {o.seats && <span className="seat">{seatText(o.seats, lang)}</span>}
      </div>
    </div>
  );
}

function Price({ fare, pax, known, t }: { fare?: { total: number; per: number }; pax: number; known: boolean; t: Dict }) {
  if (!fare) return known ? <p className="small muted">{t.fareOnIrctc}</p> : null;
  return <p className="price"><b>{rupees(fare.total)}</b> <span className="muted small">{t.forPeople(pax)}{pax > 1 ? ` · ${t.perPerson(rupees(fare.per))}` : ''}</span></p>;
}
