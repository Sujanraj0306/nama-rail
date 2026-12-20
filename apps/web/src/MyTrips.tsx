import { Fragment, useEffect, useState } from 'react';
import { accountTrips, onAccountChange, removeAccountTrip } from './accountBridge';
import { api, ApiError, deleteTripEverywhere, forgetTrip, myTrips, rememberTrip, TripView, tripSummary } from './api';
import { addDays, changeGap, countdown, COUNTDOWN_TICK_MS, dur, impossibleChange, istYmd, legCountdowns, orderTrips, pretty, short, TripItem, tripsConnect as connects, tripTimes } from './flow';
import { dayTime, Dict, errText, Lang, LEVEL_UI, time } from './i18n';
import { homeText } from './i18n-home';
import { shellText } from './i18n-shell';
import { downloadIcs, shareFamily } from './tripShare';
import { startDemo } from './Home';
import { Icon } from './Icon';
import { ConfirmSheet } from './BottomSheet';
import { linkTo, navigate } from './nav';
import { Loader } from './Loader';
import { WX_ICON, wxText } from './weather';

interface Item extends TripItem { view?: TripView; fetchedAt?: number; err?: string; device: boolean }
const MAX_LEGS = 8;

/**
 * My trips: trips saved on this phone plus the account's trips (when signed in), in time order. Trains that connect
 * show as one trip with the change between them; the user can fix the grouping (split / join) by hand.
 */
export function MyTrips({ t, lang, page, home }: { t: Dict; lang: Lang; page?: boolean; home?: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [, tick] = useState(0);

  async function load() {
    const map = new Map<string, Item>();
    for (const d of myTrips()) map.set(d.token, { token: d.token, title: d.title, firstDep: d.firstDep, lastArr: d.lastArr, demo: d.demo, device: true });
    for (const a of await accountTrips()) { // [] when signed out
      const x = map.get(a.token);
      map.set(a.token, x ? { ...x, firstDep: x.firstDep ?? a.firstDep, lastArr: x.lastArr ?? a.lastArr } : { token: a.token, title: a.title, firstDep: a.firstDep, lastArr: a.lastArr, device: false });
    }
    const list = [...map.values()];
    setItems((old) => list.map((x) => ({ ...old?.find((o) => o.token === x.token), ...x })));
    const loaded = await Promise.all(list.map(async (x): Promise<Item | null> => {
      try {
        const r = await api.trip(x.token);
        const s = tripSummary(r.view, pretty);
        if (x.device) rememberTrip(x.token, s.title, { firstDep: s.firstDep, lastArr: s.lastArr, demo: s.demo });
        // past trips are judged on the arrival with the last train's known delay: a late trip stays in the list while it runs
        return { ...x, ...s, lastArr: tripTimes(r.view).lastArr || s.lastArr, view: r.view, fetchedAt: Date.now(), err: undefined };
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) { if (x.device) forgetTrip(x.token); return null; } // merged away or expired
        return { ...x, err: (e as Error).message };
      }
    }));
    setItems(loaded.filter((x): x is Item => !!x));
  }
  useEffect(() => {
    load();
    const i = setInterval(() => tick((x) => x + 1), COUNTDOWN_TICK_MS); // countdowns
    const f = () => load();
    addEventListener('nama:ticket-added', f); addEventListener('nama:trip-deleted', f);
    const off = onAccountChange(f); // signed in: the account's trips join the list; signed out: they leave it
    return () => { clearInterval(i); removeEventListener('nama:ticket-added', f); removeEventListener('nama:trip-deleted', f); off(); };
  }, []);

  async function act(key: string, fn: () => Promise<string | void>) {
    setBusy(key); setMsg('');
    try { const m = await fn(); if (m) setMsg(m); await load(); } catch (e: any) { setMsg(errText(e, lang)); load(); } finally { setBusy(''); }
  }
  const split = (x: Item, legId: string) => act('s' + x.token + legId, async () => { const r = await api.split(x.token, legId); rememberTrip(r.token, lang === 'hi' ? 'नई यात्रा' : 'New trip'); });
  const join = (a: Item, b: Item) => act('j' + a.token, async () => { const r = await api.merge(a.token, b.token); forgetTrip(b.token); if (!a.device) rememberTrip(r.token, a.title); return r.warnings.join(' '); });
  const track = (x: Item) => act('t' + x.token, async () => { await api.track(x.token); });
  // gone from the list at once, so a reload cannot bring it back: ours is deleted (Delete trip), any other only removed
  const remove = (x: Item) => act('d' + x.token, async () => {
    setItems((old) => old?.filter((o) => o.token !== x.token) ?? old);
    const off = async () => { forgetTrip(x.token); await removeAccountTrip(x.token); }; // not ours to delete: off this phone and out of the account
    // a saved view can say Delete after signing out: the server then refuses (403) and the trip is only removed here
    if (x.view?.canDelete) { try { await deleteTripEverywhere(x.token); } catch (e) { if (e instanceof ApiError && e.status === 403) await off(); else throw e; } }
    else await off();
  });

  const h = homeText(lang);
  // Home: "My trips" with View all, the next 3 trips; no trips yet: a way to the demo trip (sample data)
  const head = home
    ? <div className="mt-head"><h2>{shellText(lang).trips}</h2><a className="link small" {...linkTo('/trips')}>{h.viewAll}<Icon name="chevron" size={15} /></a></div>
    : <h2>{t.myTrips}</h2>;
  if (!items) return page ? <section className="mytrips"><Loader label={lang === 'hi' ? 'लोड हो रहा है…' : 'Loading…'} /></section> : null;
  // Home: the demo is the "Try a demo trip" link at the bottom of Home
  if (!items.length) return page || home ? <section className="mytrips">{head}<div className="card slim empty-trips"><p className="muted">{home ? h.noTripsHome : t.noTrips}</p>
    {page && <DemoButton t={t} lang={lang} />}</div></section> : null;
  const ordered = orderTrips(items, Date.now());
  const current = home ? ordered.current.slice(0, 3) : ordered.current, past = home ? [] : ordered.past;
  const canJoin = (a: Item, b: Item) => !!a.view && !!b.view && !a.demo && !b.demo && a.view.legs.length + b.view.legs.length <= MAX_LEGS && connects(a.view, b.view);
  const card = (x: Item) => <TripCard key={x.token} x={x} t={t} lang={lang} busy={busy} onSplit={split} onTrack={track} onRemove={() => remove(x)} />;
  return (
    <section className="mytrips" aria-busy={!!busy}>
      {head}
      {msg && <div className="banner note" role="status"><Icon name="info" size={18} /><span>{msg}</span></div>}
      {current.map((x, i) => (
        <Fragment key={x.token}>
          {card(x)}
          {i < current.length - 1 && canJoin(x, current[i + 1]) && (
            <button className="join" disabled={!!busy} onClick={() => join(x, current[i + 1])}><Icon name="join" size={16} />{t.joinNext}</button>
          )}
        </Fragment>
      ))}
      {past.length > 0 && <details className="card slim past"><summary>{t.pastTrips} ({past.length})</summary>{past.map(card)}</details>}
    </section>
  );
}

/** a train as "12676 · Kovai SF Exp" (the demo's "(Delhi → Lucknow)" route suffix left out: the route is the line below) */
export const trainLabel = (l: { trainNo: string; trainName?: string }) => {
  const name = l.trainName?.replace(/\s*\([^)]*→[^)]*\)\s*$/, '').trim();
  return name && name !== l.trainNo ? `${l.trainNo} · ${name}` : l.trainNo;
};

const SKY_ICON: Record<string, string> = { clear: 'sun', cloudy: 'cloud', rain: 'rain', fog: 'fog', storm: 'storm', heat: 'heat', snow: 'snow' };
/** one weather line for a trip card: the view's summary line when the server sends it, else the first route warning */
export function weatherLine(v: TripView | undefined, lang: Lang): { text: string; icon: string; affects?: boolean } | null {
  const w = v?.weather;
  if (!w) return null;
  const sm = w.summary;
  if (sm?.line) return { text: lang === 'hi' && sm.lineHi ? sm.lineHi : sm.line, icon: SKY_ICON[sm.kind] ?? 'cloud', affects: sm.affects };
  const i = w.items?.[0];
  return i ? { text: wxText(i, lang), icon: WX_ICON[i.kind] ?? 'info', affects: true } : null;
}

const dayMonth = (ms: number, lang: Lang) => new Date(ms).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * One trip (Figma "My trips" card): status chip ("On board · 19 Dec", "Tomorrow · 20 Dec") and the countdown, big
 * departure and arrival times with stations, the train (or each train with its change line, split and countdown for
 * trips of 2+ trains), "1 train · PNR ending 91", a weather line (live or upcoming trips), then Track train (View ticket
 * before the day, with Calendar), Delete (Remove for a trip this phone cannot delete), Share.
 */
function TripCard({ x, t, lang, busy, onSplit, onTrack, onRemove }: {
  x: Item; t: Dict; lang: Lang; busy: string; onSplit: (x: Item, legId: string) => void; onTrack: (x: Item) => Promise<void>; onRemove: () => void;
}) {
  const h = homeText(lang);
  const [toast, setToast] = useState('');
  const v = x.view;
  // demo trips run on a fast clock
  const now = v?.demo && x.fetchedAt ? v.now + (Date.now() - x.fetchedAt) * (v.speed || 1) : Date.now();
  // expected times, as the trip page counts: train 1's reported delay, and the last train's (a late trip stays 'On the way'
  // past its timetable arrival); a time the view does not know falls back to the saved one (none: no countdown)
  const tt = v ? tripTimes(v) : undefined;
  const firstDep = tt?.firstDep || x.firstDep, lastArr = tt?.lastArr || x.lastArr;
  const cd = firstDep && lastArr ? countdown(firstDep, lastArr, now, lang) : null;
  // on board: the time left to the last arrival ("58 min to go"), as in the design
  const cdText = cd?.phase === 'running' && lastArr ? (lang === 'hi' ? `${dur((lastArr - now) / 60_000, lang)} बाकी` : `${dur((lastArr - now) / 60_000, lang)} to go`) : cd?.text;
  // each train's own countdown counts to when it is expected to leave (a late train 2: its late time, as the change chip)
  const legCd = v ? legCountdowns(v.legs, now, lang, v.connections) : [];
  const a = v?.legs[0], z = v?.legs[v.legs.length - 1];
  const today = istYmd(now), depDay = firstDep ? istYmd(firstDep) : '';
  const onDay = cd?.phase === 'running' || (!!depDay && depDay <= today);
  const status = !firstDep || !cd ? '' : cd.phase === 'running' ? `${h.onBoard} · ${dayMonth(firstDep, lang)}` : cd.phase === 'done' ? `${h.finished} · ${dayMonth(lastArr!, lang)}`
    : `${depDay === today ? h.today : depDay === addDays(today, 1) ? h.tomorrow : new Date(firstDep).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' })} · ${dayMonth(firstDep, lang)}`;
  const title = x.demo ? x.title.replace(/^Demo: /, '') : x.title;
  const wx = cd?.phase !== 'done' ? weatherLine(v, lang) : null;
  const pnrLine = a?.pnrPending ? h.pnrUnchecked : a?.pnr ? h.pnrEnding(/\d{2}$/.exec(a.pnr)?.[0] ?? '••') : '';
  async function share() {
    if (!v) return;
    try { if (await shareFamily(v, h.shareTitle)) { setToast(h.shareCopied); setTimeout(() => setToast(''), 2500); } } catch { /* share sheet closed */ }
  }
  async function trackIt() {
    // tracking that has not started yet starts here (as Start tracking did), then the trip opens
    if (v?.tracking && !v.tracking.started && onDay) await onTrack(x);
    navigate(`/t/${x.token}`);
  }
  return (
    <article className={`card trip ${cd?.phase ?? ''}`}>
      <div className="trip-top">
        {status && <span className={`trip-status ${cd?.phase ?? ''}`}><Icon name={cd?.phase === 'running' ? 'trainFront' : 'calendar'} size={15} />{status}</span>}
        {x.demo && <span className="pill">{t.demoTag}</span>}
        {cd && <span className={`departs ${cd.phase}`} role="timer">{cdText}</span>}
      </div>
      <a className="trip-title" {...linkTo(`/t/${x.token}`)} aria-label={title}>
        {a && z ? <>
          <span className="tt-times" aria-hidden="true"><strong>{time(a.schedDep, lang)}</strong><span className="tt-line"><Icon name="trainFront" size={18} /></span><strong>{time(z.schedArr, lang)}</strong></span>
          <span className="tt-stns" aria-hidden="true"><span>{short(a.fromName, a.from)}</span><span>{short(z.toName, z.to)}</span></span>
        </> : <span className="tt-plain"><Icon name="ticket" size={17} />{title}</span>}
      </a>
      {v ? (v.legs.length === 1 ? (
        <p className="tt-train">{trainLabel(a!)}
          {a!.cancelled && <span className="departs cancelled leg-cd"><Icon name="warn" size={13} />{t.cancelled}</span>}</p>
      ) : (
        <ol className="trip-legs">
          {v.legs.map((l, i) => {
            const c = v.connections[i];
            const ui = c && LEVEL_UI[c.level];
            return (
              <Fragment key={l.id}>
                <li className="tl-leg">
                  <span className="leg-n" aria-label={t.trainN(i + 1)}>{i + 1}</span>
                  <div>
                    <div className="tl-name"><b>{trainLabel(l)}</b></div>
                    <div className="small tl-when">{short(l.fromName, l.from)} {l.schedDep ? dayTime(l.schedDep, lang) : ''} → {short(l.toName, l.to)} {l.schedArr ? dayTime(l.schedArr, lang) : ''}</div>
                    {/* each train that has not left: its own countdown (trips of 2+ trains, e.g. train 2 while train 1 runs);
                        a cancelled train says so (any trip), never a countdown */}
                    {l.cancelled
                      ? <span className="departs cancelled leg-cd"><Icon name="warn" size={13} />{t.cancelled}</span>
                      : legCd[i] && <span className="departs before leg-cd" role="timer"><Icon name="clock" size={13} />{legCd[i]}</span>}
                  </div>
                </li>
                {i < v.legs.length - 1 && (
                  <li className="tl-change">
                    {c && ui ? (
                      <span className="change-chip" style={{ color: ui.ink, background: ui.tint }}><span className="dot" style={{ background: ui.color }} />
                        {/* the level word always, not only the colour: a red chip must say Missed. One text item (flex would
                            split the words into narrow columns, as in Hindi) */}
                        <span>{lang === 'hi' ? `${short(l.toName, l.to)} पर बदलें` : `Change at ${short(l.toName, l.to)}`} · <b>{impossibleChange(c) ? t.diffCities : ui[lang]}</b>{!impossibleChange(c) && changeGap(c) >= 0 ? ` · ${dur(changeGap(c), lang)} ${t.changeTime}` : ''}</span></span>
                    ) : <span />}
                    {!v.demo && <button className="link small" disabled={!!busy} onClick={() => onSplit(x, v.legs[i + 1].id)}><Icon name="split" size={15} />{t.splitHere}</button>}
                  </li>
                )}
              </Fragment>
            );
          })}
        </ol>
      )) : x.err ? <p className="small error">{x.err}</p> : <p className="small muted">{t.loading}</p>}
      {v && <p className="tt-meta">{h.trainsN(v.legs.length)}{pnrLine && ` · ${pnrLine}`}
        {v.tracking?.started && <span className="tracking on"><span className="dot" />{t.trackingOn}</span>}</p>}
      {wx && <p className={`tt-wx ${wx.affects ? 'affects' : ''}`}><Icon name={wx.icon} size={15} /><span>{wx.text}</span></p>}
      <div className="trip-actions">
        {onDay
          ? <button className="primary btn-sm" disabled={!!busy} onClick={trackIt}><Icon name="radar" size={16} />{busy === 't' + x.token ? '…' : h.trackTrain}</button>
          : <a className="btn primary btn-sm" {...linkTo(`/t/${x.token}?tab=tickets`)}><Icon name="ticket" size={16} />{h.viewTicket}</a>}
        {!onDay && <button className="ghost btn-sm" disabled={!v} onClick={() => v && downloadIcs(v)}><Icon name="calendar" size={15} />{h.calendar}</button>}
        {v?.canDelete
          ? <DeleteTrip t={t} busy={!!busy} onDelete={onRemove} label={h.del} />
          : <button className="ghost btn-sm remove-here" disabled={!!busy} onClick={onRemove}><Icon name="trash" size={15} />{t.removeHere}</button>}
        {v?.family && <button className="secondary btn-sm" onClick={share}><Icon name="share" size={15} />{h.share}</button>}
      </div>
      {toast && <p className="small muted" role="status">{toast}</p>}
    </article>
  );
}

/**
 * "Delete trip" with a confirm bottom sheet (no browser dialog): Delete this trip? This cannot be undone. Delete / Cancel.
 * `label`: a trip card's "Delete" button (its accessible name stays "Delete trip"); else the "Delete trip" link.
 */
export function DeleteTrip({ t, busy, onDelete, label }: { t: Dict; busy: boolean; onDelete: () => void; label?: string }) {
  const [asking, setAsking] = useState(false);
  return <>
    {label
      ? <button className="ghost btn-sm delete-trip" aria-label={t.deleteTrip} title={t.deleteTrip} disabled={busy} onClick={() => setAsking(true)}><Icon name="trash" size={15} />{label}</button>
      : <button className="link small remove delete-trip" disabled={busy} onClick={() => setAsking(true)}><Icon name="trash" size={14} />{t.deleteTrip}</button>}
    <ConfirmSheet open={asking} danger icon="trash" title={t.deleteTrip} text={t.deleteConfirm} yes={t.deleteYes} no={t.deleteNo} busy={busy}
      onNo={() => setAsking(false)} onYes={() => { setAsking(false); onDelete(); }} />
  </>;
}

/** Home with no trips yet: "Try a demo trip" (sample data, labelled on the trip). */
function DemoButton({ t, lang }: { t: Dict; lang: Lang }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return <>
    <button className="secondary wide" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await startDemo(lang); } catch (e: any) { setErr(e.message); setBusy(false); } }}>
      <Icon name="play" size={15} fill />{t.demo}</button>
    <p className="muted center small">{t.demoHint}</p>
    {err && <p className="error" role="alert">{err}</p>}
  </>;
}
