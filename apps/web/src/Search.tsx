import { useEffect, useState } from 'react';
import { api, Option, Route, SearchResult, Station, tripsAdded } from './api';
import { addDays, checkedText, dayDiff, dur, istYmd, pretty, rupees, trainsFor } from './flow';
import { Dict, errText, Lang, LEVEL_UI, noteText, time } from './i18n';
import { Icon } from './Icon';
import { navigate } from './nav';
import { StationInput } from './StationInput';

const CLASSES = ['SL', '3A', '2A'] as const;
interface Query { from: Station | null; to: Station | null; date: string; pax: number; cls: string }
const SAVED = 'nama:search';

/** Search trains: From / To / Date / Passengers / Class, then direct trains and routes with one change. */
export function Search({ t, lang }: { t: Dict; lang: Lang }) {
  const today = istYmd(Date.now());
  const saved = (() => { try { const s = JSON.parse(sessionStorage.getItem(SAVED) ?? 'null'); return s && s.q.date >= today ? s : null; } catch { return null; } })();
  const [q, setQ] = useState<Query>(saved?.q ?? { from: null, to: null, date: today, pax: 1, cls: 'SL' });
  const [res, setRes] = useState<(SearchResult & { pax: number; cls: string; date: string }) | null>(saved?.res ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (p: Partial<Query>) => setQ((x) => ({ ...x, ...p }));

  async function go() {
    if (!q.from || !q.to) { setErr(t.pickStation); return; }
    setBusy(true); setErr('');
    try {
      const r = await api.search({ from: q.from.code, to: q.to.code, date: q.date, pax: q.pax, cls: q.cls });
      const full = { ...r, pax: q.pax, cls: q.cls, date: q.date };
      setRes(full);
      sessionStorage.setItem(SAVED, JSON.stringify({ q, res: full }));
      setTimeout(() => document.getElementById('results')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) { setErr(errText(e, lang)); setRes(null); } finally { setBusy(false); }
  }

  return (
    <>
      <section className="card search">
        <div><h2><Icon name="search" size={19} />{t.searchTitle}</h2><p className="muted small">{t.searchSub}</p></div>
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
        {err && <p className="error" role="alert">{err}</p>}
      </section>
      {res && <Results r={res} t={t} lang={lang} />}
    </>
  );
}

function Results({ r, t, lang }: { r: SearchResult & { pax: number; cls: string; date: string }; t: Dict; lang: Lang }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 30_000); return () => clearInterval(i); }, []);
  const day = new Date(Date.parse(r.date + 'T12:00:00+05:30')).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const direct = all ? r.direct : r.direct.slice(0, 5);

  async function track(key: string, opts: Option[]) {
    setBusy(key); setErr('');
    try {
      const c = await api.create({ trains: trainsFor(opts, r.cls), lang });
      tripsAdded(c, `${pretty(opts[0].fromName, opts[0].from)} → ${pretty(opts[opts.length - 1].toName, opts[opts.length - 1].to)}`, 'search');
      navigate(`/t/${c.token}`);
    } catch (e: any) { setErr(errText(e, lang)); } finally { setBusy(''); }
  }
  const actions = (key: string, opts: Option[], bookUrl: string) => (
    <div className="opt-actions">
      <a className="btn secondary" href={bookUrl} target="_blank" rel="noopener">{t.book}<Icon name="external" size={15} /></a>
      {opts.every((o) => o.runsOnDate || o.runningDaysUnknown) && <button className="primary" disabled={!!busy} onClick={() => track(key, opts)}>{busy === key ? '…' : t.trackTrip}</button>}
    </div>
  );

  return (
    <section className="results" id="results" aria-live="polite">
      <div className="res-head">
        <h2>{t.resultsFor} {day}</h2>
        {/* 'Checked …' only next to live trains that came back, never next to the 2016 timetable or an empty list */}
        {r.source === 'live' && (r.direct.length > 0 || r.oneChange.length > 0) && <span className="small muted"><span className="dot" />{checkedText(r.checkedAt, Date.now(), (x) => time(x, lang), lang)}</span>}
      </div>
      {r.note && <div className="banner note"><Icon name="info" size={18} /><span>{noteText(r.noteCode, r.note, lang)}</span></div>}
      {err && <p className="error" role="alert">{err}</p>}

      <h3 className="over">{t.direct} · {r.direct.length}</h3>
      {r.direct.length ? direct.map((o) => (
        <article className="card slim opt" key={`${o.trainNo}-${o.dep}`}>
          <TrainRow o={o} t={t} lang={lang} cls={r.cls} />
          <Price fare={o.fare && { total: o.fare.total, per: o.fare.perPerson }} pax={r.pax} known={r.source === 'live'} t={t} />
          {actions(`d${o.trainNo}${o.dep}`, [o], o.bookUrl)}
        </article>
      )) : <p className="muted small empty">{t.noDirect}</p>}
      {r.direct.length > 5 && !all && <button className="link" onClick={() => setAll(true)}>{t.showAll(r.direct.length)}<Icon name="down" size={16} /></button>}

      <h3 className="over">{t.oneChange} · {r.oneChange.length}</h3>
      {r.oneChange.length ? r.oneChange.map((rt) => <RouteCard key={`${rt.legs[0].trainNo}-${rt.legs[1].trainNo}-${rt.legs[1].dep}`} rt={rt} r={r} t={t} lang={lang} actions={actions} />)
        : <p className="muted small empty">{t.noChange}</p>}
    </section>
  );
}

function RouteCard({ rt, r, t, lang, actions }: { rt: Route; r: SearchResult & { pax: number; cls: string }; t: Dict; lang: Lang; actions: (k: string, o: Option[], url: string) => JSX.Element }) {
  const ui = LEVEL_UI[rt.level];
  return (
    <article className="card slim opt route">
      <TrainRow o={rt.legs[0]} t={t} lang={lang} cls={r.cls} n={1} />
      <div className="change-chip" style={{ color: ui.ink, background: ui.tint }}>
        <span className="dot" style={{ background: ui.color }} />
        <span><b>{lang === 'hi' ? `${pretty(rt.changeName, rt.changeAt)} पर बदलें` : `Change at ${pretty(rt.changeName, rt.changeAt)}`}</b> · {dur(rt.changeMin, lang)} {t.changeTime} · {ui[lang]}</span>
      </div>
      <TrainRow o={rt.legs[1]} t={t} lang={lang} cls={r.cls} n={2} />
      <Price fare={rt.totalFare && rt.perPerson ? { total: rt.totalFare, per: rt.perPerson } : undefined} pax={r.pax} known={r.source === 'live'} t={t} />
      {actions(`r${rt.legs[0].trainNo}${rt.legs[1].trainNo}${rt.legs[1].dep}`, rt.legs, rt.legs[0].bookUrl)}
    </article>
  );
}

function TrainRow({ o, t, lang, cls, n }: { o: Option; t: Dict; lang: Lang; cls: string; n?: number }) {
  const plus = dayDiff(o.dep, o.arr);
  return (
    <div className="train-row">
      <div className="tr-name">{n && <span className="leg-n">{n}</span>}<span><b>{o.trainName || o.trainNo}</b> <span className="muted small">{o.trainNo}</span></span></div>
      <div className="tr-times">
        <div><strong>{time(o.dep)}</strong><small>{pretty(o.fromName, o.from)}</small></div>
        <div className="tr-dur"><small>{dur(o.durationMin, lang)}</small><span /></div>
        <div className="end"><strong>{time(o.arr)}{plus > 0 && <sup title={t.nextDay}>+{plus}</sup>}</strong><small>{pretty(o.toName, o.to)}</small></div>
      </div>
      <div className="tr-meta">
        {o.classes.map((c) => <span key={c} className={`cls ${c === cls ? 'on' : ''}`}>{c}</span>)}
        {!o.runsOnDate && (o.runningDaysUnknown ? <span className="flag">{t.daysUnknown}</span> : <span className="flag bad">{t.notRunning}</span>)}
        {o.seats && <span className="seat">{o.seats}</span>}
      </div>
    </div>
  );
}

function Price({ fare, pax, known, t }: { fare?: { total: number; per: number }; pax: number; known: boolean; t: Dict }) {
  if (!fare) return known ? <p className="small muted">{t.fareOnIrctc}</p> : null;
  return <p className="price"><b>{rupees(fare.total)}</b> <span className="muted small">{t.forPeople(pax)}{pax > 1 ? ` · ${t.perPerson(rupees(fare.per))}` : ''}</span></p>;
}
