import { Fragment, useEffect, useState } from 'react';
import { accountTrips, onAccountChange, removeAccountTrip } from './accountBridge';
import { api, ApiError, deleteTripEverywhere, forgetTrip, myTrips, rememberTrip, TripView, tripSummary } from './api';
import { changeGap, countdown, COUNTDOWN_TICK_MS, dur, impossibleChange, legCountdowns, orderTrips, pretty, short, TripItem, tripsConnect as connects, tripTimes } from './flow';
import { dayTime, Dict, errText, Lang, LEVEL_UI } from './i18n';
import { Icon } from './Icon';
import { linkTo } from './nav';

interface Item extends TripItem { view?: TripView; fetchedAt?: number; err?: string; device: boolean }
const MAX_LEGS = 8;

/**
 * My trips: trips saved on this phone plus the account's trips (when signed in), in time order. Trains that connect
 * show as one trip with the change between them; the user can fix the grouping (split / join) by hand.
 */
export function MyTrips({ t, lang, page }: { t: Dict; lang: Lang; page?: boolean }) {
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

  if (!items) return page ? <section className="mytrips"><div className="skeleton short" /></section> : null;
  if (!items.length) return page ? <section className="mytrips"><h2>{t.myTrips}</h2><p className="card slim muted">{t.noTrips}</p></section> : null;
  const { current, past } = orderTrips(items, Date.now());
  const canJoin = (a: Item, b: Item) => !!a.view && !!b.view && !a.demo && !b.demo && a.view.legs.length + b.view.legs.length <= MAX_LEGS && connects(a.view, b.view);
  const card = (x: Item) => <TripCard key={x.token} x={x} t={t} lang={lang} busy={busy} onSplit={split} onTrack={track} onRemove={() => remove(x)} />;
  return (
    <section className="mytrips" aria-busy={!!busy}>
      <h2>{t.myTrips}</h2>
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

function TripCard({ x, t, lang, busy, onSplit, onTrack, onRemove }: {
  x: Item; t: Dict; lang: Lang; busy: string; onSplit: (x: Item, legId: string) => void; onTrack: (x: Item) => void; onRemove: () => void;
}) {
  const v = x.view;
  // demo trips run on a fast clock
  const now = v?.demo && x.fetchedAt ? v.now + (Date.now() - x.fetchedAt) * (v.speed || 1) : Date.now();
  // expected times, as the trip page counts: train 1's reported delay, and the last train's (a late trip stays 'On the way'
  // past its timetable arrival); a time the view does not know falls back to the saved one (none: no countdown)
  const tt = v ? tripTimes(v) : undefined;
  const firstDep = tt?.firstDep || x.firstDep, lastArr = tt?.lastArr || x.lastArr;
  const cd = firstDep && lastArr ? countdown(firstDep, lastArr, now, lang) : null;
  // each train's own countdown counts to when it is expected to leave (a late train 2: its late time, as the change chip)
  const legCd = v ? legCountdowns(v.legs, now, lang, v.connections) : [];
  return (
    <article className="card trip">
      <div className="trip-head">
        <a className="trip-title" {...linkTo(`/t/${x.token}`)}><Icon name="ticket" size={17} /><span>{x.demo ? x.title.replace(/^Demo: /, '') : x.title}</span></a>
        {x.demo && <span className="pill">{t.demoTag}</span>}
      </div>
      {cd && <p className={`departs ${cd.phase}`} role="timer"><Icon name="clock" size={15} />{cd.text}</p>}
      {v ? (
        <ol className="trip-legs">
          {v.legs.map((l, i) => {
            const c = v.connections[i];
            const ui = c && LEVEL_UI[c.level];
            return (
              <Fragment key={l.id}>
                <li className="tl-leg">
                  <span className="leg-n" aria-label={t.trainN(i + 1)}>{i + 1}</span>
                  <div>
                    <div className="tl-name"><b>{l.trainName ?? l.trainNo}</b> <span className="muted small">{l.trainNo}</span></div>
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
      ) : x.err ? <p className="small error">{x.err}</p> : <p className="small muted">{t.loading}</p>}
      <div className="trip-foot">
        {v?.tracking && (v.tracking.started
          ? <span className="tracking on"><span className="dot" />{t.trackingOn}</span>
          : <button className="secondary" disabled={!!busy} onClick={() => onTrack(x)}><Icon name="radar" size={16} />{busy === 't' + x.token ? '…' : t.startTracking}</button>)}
        <a className="btn primary" {...linkTo(`/t/${x.token}`)}>{t.open}<Icon name="arrow" size={16} /></a>
      </div>
      {v?.tracking && !v.tracking.started && <p className="small muted">{t.trackingFrom(dayTime(v.tracking.from, lang))}</p>}
      {v?.canDelete
        ? <DeleteTrip t={t} busy={!!busy} onDelete={onRemove} />
        : <button className="link small remove" disabled={!!busy} onClick={onRemove}>{t.removeHere}</button>}
    </article>
  );
}

/** "Delete trip" with an in-page confirm (no browser dialog): Delete this trip? This cannot be undone. Delete / Cancel. */
export function DeleteTrip({ t, busy, onDelete }: { t: Dict; busy: boolean; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button className="link small remove delete-trip" disabled={busy} onClick={() => setAsking(true)}><Icon name="trash" size={14} />{t.deleteTrip}</button>;
  return (
    <div className="banner note confirm-delete" role="alertdialog" aria-label={t.deleteTrip}>
      <Icon name="warn" size={18} />
      <div><p>{t.deleteConfirm}</p>
        <div className="opt-actions">
          <button className="secondary" onClick={() => setAsking(false)}>{t.deleteNo}</button>
          <button className="primary danger" disabled={busy} onClick={() => { setAsking(false); onDelete(); }}>{t.deleteYes}</button>
        </div></div>
    </div>
  );
}
