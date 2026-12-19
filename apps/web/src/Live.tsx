import { useEffect, useRef, useState } from 'react';
import { arrivalText, type ConnectionResult, type Level } from '@nama/engine';
import { api, deleteTripEverywhere, forgetTrip, LegView, newestOnly, rememberTrip, TripView, tripSummary, tripsAdded } from './api';
import { countdown, COUNTDOWN_TICK_MS, impossibleChange, istYmd, pretty, riskLine, tripTimes } from './flow';
import { dayTime, Dict, errText, Lang, LEVEL_UI, mins, noteText, time } from './i18n';
import { serverSig, simStartFor } from './offline';
import { RouteMap, StopList } from './RouteMap';
import { useGps } from './gps';
import { markerLabel, useTracking } from './useTracking';
import { OfflinePanel, OfflineReady, WakeLockToggle } from './OfflinePanel';
import { prefetchRouteTiles, routeSig } from './tiles';
import { Icon } from './Icon';
import { navigate } from './nav';
import { TrainForm, WARN_KEY } from './Tickets';
import { maskPnr, offersTrainNo, pnrForMask } from './pendingPnr';
import { StationBanner } from './StationBanner';
import { CallReminderCard, StationAlarm } from './CallReminder';
import { dueStation } from './arrivalBanner';
import { WeatherWatch } from './WeatherWatch';
import { TrainFacts } from './TrainFacts';
import { waLink } from './contact';
import { RefundButton, TrainCards } from './TripCards';
import { DeleteTrip } from './MyTrips';
import { mapPoints, showRefund, worstChange } from './trip';
import { deviceId } from './device';
import { loadConfig, useWaEnabled } from './flags';
import { trainOnTrack } from './track';
import { NextStation } from './NextStation';
import { WhatsAppUpdates } from './WhatsAppUpdates';

const M = 60_000;
const lv = (l: Level) => ({ '--lv': LEVEL_UI[l].color, '--lv-tint': LEVEL_UI[l].tint, '--lv-ink': LEVEL_UI[l].ink }) as any;

/** Live status of one trip (also the family's read-only view). */
export function Live({ token, t, lang, family }: { token: string; t: Dict; lang: Lang; family?: boolean }) {
  const [view, setView] = useState<TripView | null>(null);
  const [offline, setOffline] = useState<{ savedAt: number } | null>(null);
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  const [err, setErr] = useState('');
  const [share, setShare] = useState(localStorage.getItem('nama:share') === '1');
  const [isNew, setIsNew] = useState(location.search.includes('new=1'));
  const [warn, setWarn] = useState<string[]>(() => { try { const w = JSON.parse(sessionStorage.getItem(WARN_KEY) ?? 'null'); return w?.token === token ? w.warnings : []; } catch { return []; } });
  const [toast, setToast] = useState('');
  const [deleting, setDeleting] = useState(false);
  const device = deviceId(); // the phone's random id (device.ts); crowd positions keep only its first 12 characters

  // polls overlap (the 30 s timer, the network coming back, a new train): an answer older than one already used is
  // dropped, so a slow poll that times out after a newer one succeeded never puts the page back into offline mode
  const polls = useRef(newestOnly()).current;
  async function load() {
    const n = polls.start();
    try {
      const r = family ? await api.family(token) : await api.trip(token); // family: `token` is the read-only family token
      if (!polls.use(n)) return;
      setView(r.view); setOffline(r.offline ? { savedAt: r.savedAt } : null); setErr(''); if (!r.offline) setFetchedAt(r.savedAt);
      if (!family) { const s = tripSummary(r.view, pretty); rememberTrip(token, s.title, { firstDep: s.firstDep, lastArr: s.lastArr, demo: s.demo }); }
    } catch (e: any) { if (polls.isNewest(n)) setErr(e.message); }
  }
  useEffect(() => { load(); const i = setInterval(load, view?.demo ? 5000 : 30000); return () => clearInterval(i); }, [token, view?.demo]);
  useEffect(() => { if (warn.length) sessionStorage.removeItem(WARN_KEY); }, []);
  // the network went or came back: check at once (back online, the server's view replaces the phone's estimate)
  useEffect(() => { const f = () => { load(); }; addEventListener('online', f); addEventListener('offline', f); return () => { removeEventListener('online', f); removeEventListener('offline', f); }; }, [token]);

  // GPS while the page is open (works without internet); ?simulateGps=1 on localhost replays fixes along the route
  const gps = useGps(!family, () => simStartFor(view, Date.now()));
  const fix = gps.fix;
  // the phone's own tracking: the server's view online, GPS and the saved trip offline (alerts never twice)
  const tr = useTracking({ view, offline, fix, token, lang, fetchedAt, family, test: gps.simulated });
  // while online, save the map tiles along the route for offline (once per route)
  const sig = view ? routeSig(view) : '';
  useEffect(() => { if (view && !family && !offline) prefetchRouteTiles(view, token); }, [sig, !!offline]);

  // Opt-in anonymous position sharing, every 2 minutes (never a replayed test fix)
  useEffect(() => {
    if (!share || !fix || fix.simulated || !view || offline || view.demo) return;
    const running = view.legs.find((l) => view.now >= l.schedDep && view.now <= l.schedArr + 3_600_000);
    if (!running) return;
    const k = 'nama:lastshare'; if (Date.now() - Number(localStorage.getItem(k) ?? 0) < 120_000) return;
    localStorage.setItem(k, String(Date.now()));
    api.position(token, { legId: running.id, lat: fix.lat, lon: fix.lon, device }).catch(() => {});
  }, [fix, share, view, offline]);

  if (err && !view) return (
    <main><p className="error">{/not found/i.test(err) ? t.notFound : err}</p>
      <button className="secondary" onClick={() => { if (/not found/i.test(err)) forgetTrip(token); navigate('/'); }}><Icon name="back" size={16} />{lang === 'hi' ? 'होम' : 'Home'}</button></main>
  );
  if (!view || !tr) return <main><div className="skeleton" /></main>;

  // offline: the engine re-run on the phone (useTracking); online: the server's view with the clock moving
  const conns: ConnectionResult[] = tr.conns;
  const now = tr.now, runningLegId = tr.runningLegId;
  let srcLabel = '';
  const arrivals = tr.arrivals; // "your station is coming": the server's view, or offline the phone's GPS estimate
  const running = view.legs.find((l) => l.id === runningLegId);
  const last = view.legs[view.legs.length - 1];
  const trackingNow = !family && (!!running || (!!view.tracking?.started && !!last && now <= last.schedArr + (last.delayMin ?? 0) * M + 3_600_000));
  if (offline) {
    srcLabel = tr.summary?.source === 'gps' ? t.posGps : t.posEstimate;
  } else if (running && running.delayMin === undefined && !view.demo) {
    srcLabel = `${t.posEstimate} · ${t.posEstimateSub}`; // no reading yet: never "Railway feed"
  } else if (running) {
    const age = running.dataAt ? Math.round((Date.now() - running.dataAt) / 60000) : undefined;
    srcLabel = `${(t.source as any)[running.source ?? 'feed'] ?? running.source}${age !== undefined && !view.demo ? ` · ${age} ${t.minAgo}` : ''}`;
  }
  const focus = conns.find((c) => !c.dependsOnPlanB && c.level !== 'green') ?? conns[0];
  const points = mapPoints(view.legs, conns, lang); // start, end and each change station, labelled
  const familyUrl = view.family ? `${location.origin}/f/${view.family}` : ''; // read-only token, never the trip token
  const title = tripSummary(view, pretty).title.replace(/^Demo: /, '');
  const next = arrivals?.[0];
  // Plan B (recovery) is always one tap away; at At risk / Missed it moves under the status, filled in the level's colour
  // the worst change that does not depend on plan B (a Missed change 2 wins over a Tight change 1); it opens that change
  const worst = worstChange(conns);
  const hotLevel: Level | undefined = conns.length ? worst?.level : view.level;
  const hot = !family && (hotLevel === 'orange' || hotLevel === 'red');
  const planBLabel = view.legs.length === 1 ? t.tripOptions : t.planBBtn;
  const toPlanB = () => navigate(`/t/${token}/recovery${hot && worst ? `?i=${conns.indexOf(worst)}` : ''}`);
  const bannerShown = !family && !!dueStation(arrivals); // within 20 min the banner says it; the card covers 20 to 90 min
  // the train on its track (the line through every station it passes, else straight between stops), pointing the way it goes
  const onTrack = trainOnTrack(view.legs, tr.marker, family ? null : fix);
  const trainAt = tr.marker && { ...tr.marker, label: markerLabel(tr.marker, t, lang), ...(onTrack ? { lat: onTrack.lat, lon: onTrack.lon, km: onTrack.km, bearing: onTrack.bearing, track: onTrack.track } : {}) };
  const onLeg = onTrack && view.legs.find((l) => l.id === onTrack.legId);
  // "Live" only when the train itself is placed from a fresh live position (the same as the map's label); the
  // timetable (even with the feed's delay), GPS and offline are estimates
  const nextLive = !offline && !view.demo && !!onLeg && tr.marker?.kind === 'live';
  const offEta = offline && tr.summary ? { ...(tr.summary.next ? { [tr.summary.next.code]: tr.summary.next.etaAt } : {}), ...(tr.summary.getDown ? { [tr.summary.getDown.code]: tr.summary.getDown.etaAt } : {}) } : undefined;

  return (
    <main className="live">
      {view.demo && <div className="badge">{t.demoBadge}</div>}
      {family && <div className="badge soft"><Icon name="eye" size={14} />{t.familyTitle}</div>}
      {offline && <div className="banner"><Icon name="wifiOff" size={18} /><span>{t.offline}</span></div>}
      {!family && <StationBanner token={token} arrivals={arrivals} lang={lang} />}
      {!family && <StationAlarm token={token} arrivals={arrivals} lang={lang} />}
      {warn.length > 0 && !family && <div className="banner note" role="status"><Icon name="info" size={18} /><span>{warn.join(' ')}</span><button className="x" aria-label="Close" onClick={() => setWarn([])}><Icon name="x" size={16} /></button></div>}
      {isNew && !family && <AddMore view={view} t={t} lang={lang} onAdded={(m) => { if (m) setWarn([m]); load(); }} onDone={() => { setIsNew(false); history.replaceState({}, '', `/t/${token}`); load(); }} />}

      <div className="live-grid">
        <div className="col">
          <h2 className="trip-h">{title}</h2>
          <TrainFacts legs={view.legs} t={t} lang={lang} />{/* cancelled / diverted / rescheduled from the live status: first */}
          <TripStatus view={view} now={now} t={t} lang={lang} family={family} onTrack={async () => { try { await api.track(token); await load(); } catch (e: any) { setToast(e.message); } }} />
          {view.dataNote && <div className="banner note"><Icon name="info" size={18} /><span>{lang === 'hi' && view.dataNotes?.length ? view.dataNotes.map((c) => noteText(c === 'timetable2016' ? 'tripTimetable2016' : c, '', lang)).join('। ') : view.dataNote}</span></div>}
          {conns.length ? <RiskLines conns={conns} legs={view.legs} token={token} t={t} lang={lang} family={family} /> : (
            <HeadDelay delayMin={offline ? tr.summary?.delayMin : running?.delayMin} estimate={!!offline} name={view.legs[0]?.trainName} level={view.level} t={t} lang={lang} />
          )}
          {hot && <div className="planb-hot" style={lv(hotLevel!)}><p className="strong">{t.planBReady}</p><button className="primary wide planb-btn" onClick={toPlanB}><Icon name="swap" size={17} />{planBLabel}<Icon name="arrow" size={17} /></button></div>}
          <WeatherWatch weather={view.weather} now={now} t={t} lang={lang} demo={view.demo} firstDep={view.legs[0]?.schedDep} lastArr={last ? last.schedArr + (last.delayMin ?? 0) * M : undefined} />{/* weather watch: its own line, never part of the level */}
          {next && next.minutesAway <= 90 && !bannerShown && <p className="card slim arrive"><Icon name="pin" size={18} /><span><small className="over">{t.gettingDown}</small><br />{arrivalText({ name: next.name, minutes: next.minutesAway, final: next.final }, lang)}</span></p>}
          {srcLabel && <p className="src"><span className={`dot ${offline ? 'grey' : ''}`} />{srcLabel}</p>}
          {offline && tr.summary && <OfflinePanel s={tr.summary} t={t} lang={lang} gpsError={gps.error} simulated={gps.simulated} />}
          {trackingNow && <WakeLockToggle t={t} tracking={trackingNow}><OfflineReady view={view} token={token} t={t} lang={lang} /></WakeLockToggle>}
        </div>

        <div className="mapwrap">
          <RouteMap legs={view.legs} now={now} runningLegId={runningLegId} points={points} train={trainAt} follow lang={lang} />
          {onTrack && onLeg && <NextStation leg={onLeg} on={onTrack} delayMin={offline ? tr.summary?.delayMin ?? onLeg.delayMin : onLeg.delayMin} live={nextLive} eta={offEta} lang={lang} />}
          {offline && running && <StopList leg={running} now={now} delayMin={tr.summary?.delayMin} />}
        </div>

        <div className="col">
          <TrainCards legs={view.legs} conns={conns} token={token} t={t} lang={lang} family={family} est={offline ? tr.summary : null} />
          {!family && (
            <div className="actions">
              {!hot && <button className="secondary wide planb-btn" onClick={toPlanB}><Icon name="swap" size={17} />{planBLabel}<Icon name="arrow" size={17} /></button>}
              <div className="tiles">
                <PushButton token={token} t={t} />
                {familyUrl && <button className="tile" onClick={async () => { try { await (navigator.share ? navigator.share({ title: 'Nama Rail', url: familyUrl }) : navigator.clipboard.writeText(familyUrl)); setToast(t.copied); } catch {} }}><span className="ib"><Icon name="users" /></span>{t.share}</button>}
                <button className="tile" onClick={() => downloadIcs(view)}><span className="ib"><Icon name="calendar" /></span>{t.calendar}</button>
                <WhatsAppButton code={view.code} t={t} />
              </div>
              {/* under "Add to calendar": a call ~15 min before each get-down station, this trip only, off by default */}
              <CallReminderCard token={token} value={view.callReminder} lang={lang} />
              {/* next to the call switch: WhatsApp updates for this trip (Twilio, limited testing), off by default */}
              <WhatsAppUpdates token={token} lang={lang} />
              <label className="toggle card slim"><span><b>{t.help}</b><br /><small className="muted">{t.helpSub}</small></span>
                <input type="checkbox" checked={share} onChange={(e) => { setShare(e.target.checked); localStorage.setItem('nama:share', e.target.checked ? '1' : '0'); }} /></label>
              <Review view={view} t={t} />
              {/* this account or phone made the trip: delete it for good (My trips forgets it too) */}
              {view.canDelete && !offline && <DeleteTrip t={t} busy={deleting} onDelete={async () => {
                setDeleting(true);
                try { await deleteTripEverywhere(token); navigate('/'); } catch (e: any) { setToast(errText(e, lang)); setDeleting(false); }
              }} />}
            </div>
          )}
          {view.alerts.length + tr.localAlerts.length > 0 && (
            <details className="card slim alerts"><summary>{lang === 'hi' ? 'अलर्ट' : 'Alerts'} ({view.alerts.length + tr.localAlerts.length})</summary>
              {/* offline: the phone's own alerts first, labelled as estimates (gone once the server's view is back) */}
              {tr.localAlerts.slice().reverse().map((a) => (
                <p key={'l' + a.sig} className="alert local" data-sig={a.sig}>{a.kind === 'arrival' ? <Icon name="pin" size={14} /> : <span className="dot" style={{ background: LEVEL_UI[a.to ?? 'green'].color }} />}
                  <span>{dayTime(a.time, lang)} · {a.arrival ? arrivalText(a.arrival, lang) : <><b>{LEVEL_UI[a.to ?? 'green'][lang]}</b> · {a.reason}</>} <span className="src-tag">{a.src === 'gps' ? t.posGps : t.posEstimate}</span></span></p>
              ))}
              {view.alerts.slice().reverse().map((a, i) => a.kind === 'arrival'
                ? <p key={i} className="alert" data-sig={serverSig(a)}><Icon name="pin" size={14} /><span>{dayTime(a.time, lang)} · {a.reason}</span></p>
                : <p key={i} className="alert" data-sig={serverSig(a)}><span className="dot" style={{ background: LEVEL_UI[a.to].color }} /><span>{dayTime(a.time, lang)} · <b>{LEVEL_UI[a.to][lang]}</b> · {a.reason}</span></p>)}
            </details>
          )}
        </div>
      </div>
      {toast && <div className="toast" onAnimationEnd={() => setToast('')}>{toast}</div>}
    </main>
  );
}

/** One train, no change: the delay as the headline (offline: the phone's estimate, labelled so). */
function HeadDelay({ delayMin, estimate, name, level, t, lang }: { delayMin?: number; estimate: boolean; name?: string; level: Level; t: Dict; lang: Lang }) {
  return (
    <section className="level" style={lv(level)}>
      <h1>{delayMin && delayMin > 0 ? mins(delayMin, lang) + (lang === 'hi' ? ' देर' : ' late') : LEVEL_UI.green[lang]}</h1>
      <p>{name}{estimate ? ` · ${t.posEstimate}` : ''}</p>
    </section>
  );
}

/** Before the trip: countdown to the first train and whether live checks have started (with a button to start them now). */
function TripStatus({ view, now, t, lang, family, onTrack }: { view: TripView; now: number; t: Dict; lang: Lang; family?: boolean; onTrack: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  // the countdown moves on its own between data refreshes, and when one fails (the phone's clock; the demo keeps its own)
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), COUNTDOWN_TICK_MS); return () => clearInterval(i); }, []);
  const a = view.legs[0], z = view.legs[view.legs.length - 1];
  if (!a || !z) return null;
  // the same expected times as My trips: train 1's reported delay, the last train's delay (0 when unknown: no countdown)
  const tt = tripTimes(view), at = view.demo ? now : Math.max(now, Date.now());
  const cd = tt.firstDep && tt.lastArr ? countdown(tt.firstDep, tt.lastArr, at, lang) : { phase: 'done' as const, text: '' };
  const tr = view.tracking;
  if (cd.phase !== 'before' && (!tr || tr.started)) return null;
  return (
    <section className="card slim status">
      <div className="row">
        {cd.phase === 'before' ? <span className="departs before"><Icon name="clock" size={16} />{cd.text}</span> : <span />}
        {tr?.started && <span className="tracking on"><span className="dot" />{t.trackingOn}</span>}
      </div>
      {cd.phase === 'before' && <p className="small muted">{pretty(a.trainName, a.trainNo)} · {pretty(a.fromName, a.from)} {dayTime(a.schedDep, lang)}</p>}
      {tr && !tr.started && <p className="small muted">{t.trackingFrom(dayTime(tr.from, lang))}</p>}
      {tr && !tr.started && !family && (
        <button className="secondary wide" disabled={busy} onClick={async () => { setBusy(true); try { await onTrack(); } finally { setBusy(false); } }}><Icon name="radar" size={17} />{busy ? '…' : t.startTracking}</button>
      )}
    </section>
  );
}

/** One big coloured status per change: 'Change at Lucknow · Tight · 25 min to change, decide by 9:40 pm'. Details behind a tap. */
function RiskLines({ conns, legs, token, t, lang, family }: { conns: ConnectionResult[]; legs: LegView[]; token: string; t: Dict; lang: Lang; family?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {conns.map((c, i) => {
        const name = pretty(legs[c.index]?.toName, c.at);
        // train 1 ends in one city and train 2 starts in another: 'Not possible' with the engine's reason, never a margin
        const impossible = impossibleChange(c);
        const line = impossible ? { head: (lang === 'hi' ? `${name} पर ट्रेन बदलें` : `Change at ${name}`), level: t.notPossible, detail: t.diffCities, text: `${name}: ${t.diffCities}` }
          : riskLine(c, name, LEVEL_UI[c.level][lang], (x) => time(x, lang), lang);
        const isOpen = open === i;
        return (
          <section key={i} className={`level risk ${c.dependsOnPlanB ? 'planb-dep' : ''}`} style={lv(c.level)} aria-label={line.text}>
            <small>{line.head.toUpperCase()}</small>
            <h1>{line.level}</h1>
            <p className="strong">{line.detail}</p>
            {/* a missed change: the refund (TDR) right here, not only inside the options */}
            {!family && showRefund(c) && <RefundButton token={token} index={i} lang={lang} />}
            <button className="risk-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i)}>{isOpen ? t.hideDetails : t.details}<Icon name="down" size={16} /></button>
            {isOpen && (
              <div className="risk-body">
                <p>{c.reason}</p>
                {/* a change between two cities: only the engine's reason, no level line and no time to spare */}
                {/* 'You will make your connection' only when there is a reading (or a later level) behind it */}
                {!impossible && (c.level !== 'green' || legs[c.index]?.delayMin !== undefined) && <p className="strong">{lang === 'hi' ? LEVEL_UI[c.level].hiLine : LEVEL_UI[c.level].enLine}</p>}
                {!impossible && <div className="metric"><b>{mins(Math.abs(c.marginMin), lang)}</b>{c.marginMin >= 0 ? t.spare : t.short}</div>}
                {!family && conns.length > 1 && c.level !== 'green' && <button className="link" onClick={() => navigate(`/t/${token}/recovery?i=${i}`)}>{t.optionsAt(name)}<Icon name="arrow" size={16} /></button>}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

/** The server's notes when the added train is already in the trip (trips.ts ALREADY_IN_TRIP, TICKET_ADDED). */
const IN_TRIP_EN = 'This train is already in this trip.';
const TICKET_ADDED_EN = 'This train is already in this trip. Its ticket was added.';

/** After a new ticket: is this the whole trip? Add the next train by PNR, or by train number (new trip merged into this one). */
function AddMore({ view, t, lang, onAdded, onDone }: { view: TripView; t: Dict; lang: Lang; onAdded: (warning: string) => void; onDone: () => void }) {
  const [adding, setAdding] = useState(false);
  const [byNumber, setByNumber] = useState(!view.legs.some((l) => l.pnr));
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
    <section className="card accent"><h3>{t.addNext}</h3>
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

/**
 * Alerts on this phone, no account needed: the subscription is saved for this trip and for the phone (device id), so
 * every trip made on this phone later alerts here too. A phone that already allowed notifications re-sends its
 * subscription twice a day at most (subscriptions change, and rows expire after 30 days).
 */
function PushButton({ token, t }: { token: string; t: Dict }) {
  const [on, setOn] = useState(localStorage.getItem('nama:push:' + token) === '1');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
    const k = 'nama:devpush', last = Number(localStorage.getItem(k) ?? 0);
    if (Date.now() - last < 12 * 3_600_000) return;
    navigator.serviceWorker.ready.then((reg) => reg.pushManager?.getSubscription()).then(async (sub) => {
      if (!sub) return;
      await api.devicePush(deviceId(), sub.toJSON());
      localStorage.setItem(k, String(Date.now()));
    }).catch(() => {});
  }, []);
  async function enable() {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) { setMsg(t.install); return; }
      const perm = await Notification.requestPermission(); if (perm !== 'granted') return;
      const { vapidPublic } = await loadConfig();
      const reg = await navigator.serviceWorker.ready;
      if (vapidPublic) {
        const key = Uint8Array.from(atob(vapidPublic.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((vapidPublic.length + 3) % 4)), (c) => c.charCodeAt(0));
        const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
        await api.push(token, sub.toJSON());
        await api.devicePush(deviceId(), sub.toJSON()).then(() => localStorage.setItem('nama:devpush', String(Date.now()))).catch(() => {});
      }
      localStorage.setItem('nama:push:' + token, '1'); setOn(true);
    } catch (e: any) { setMsg(e.message); }
  }
  return <>{on ? <div className="btn tile on"><span className="ib"><Icon name="check" /></span>{t.alertsOn}</div> : <button className="tile" onClick={enable}><span className="ib"><Icon name="bell" /></span>{t.alerts}</button>}{msg && <p className="small muted note">{msg}</p>}</>;
}

/** Follow the trip on WhatsApp: hidden while WhatsApp is off (waEnabled false). */
function WhatsAppButton({ code, t }: { code: string; t: Dict }) {
  const wa = useWaEnabled();
  const [num, setNum] = useState('');
  useEffect(() => { loadConfig().then((c) => setNum(c.whatsapp)).catch(() => {}); }, []);
  if (!num || !wa) return null;
  return <a className="btn tile wa" href={waLink(num, code)} target="_blank" rel="noopener noreferrer"><span className="ib"><Icon name="message" /></span>{t.whatsapp}</a>;
}

function Review({ view, t }: { view: TripView; t: Dict }) {
  const done = view.legs.filter((l) => view.now > l.schedArr + (l.delayMin ?? 0) * 60_000);
  const [sent, setSent] = useState<string[]>(JSON.parse(localStorage.getItem('nama:rev:' + view.token) ?? '[]'));
  const [tags, setTags] = useState<string[]>([]);
  const l = done.find((x) => !sent.includes(x.id));
  if (!l) return sent.length ? <p className="small muted center">{t.thanks}</p> : null;
  const TAGS = ['On time', 'Clean', 'Crowded', 'Good food', 'Safe at night'];
  async function rate(stars: number) {
    try { await api.review(view.token, { legId: l!.id, stars, tags }); } catch {}
    const s = [...sent, l!.id]; setSent(s); localStorage.setItem('nama:rev:' + view.token, JSON.stringify(s));
  }
  return (
    <section className="card slim"><b>{t.review}</b> <span className="muted small">{l.trainName}</span>
      <div className="tags">{TAGS.map((x) => <button key={x} className={tags.includes(x) ? 'tag on' : 'tag'} onClick={() => setTags(tags.includes(x) ? tags.filter((y) => y !== x) : [...tags, x])}>{t.reviewTags[x] ?? x}</button>)}</div>
      <div className="stars">{[1, 2, 3, 4, 5].map((s) => <button key={s} aria-label={`${s} of 5`} onClick={() => rate(s)}><Icon name="star" size={26} fill /></button>)}</div>
    </section>
  );
}

function downloadIcs(v: TripView) {
  const f = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ev = v.legs.map((l) => `BEGIN:VEVENT\nUID:${v.token}-${l.id}@namarail\nDTSTAMP:${f(Date.now())}\nDTSTART:${f(l.schedDep)}\nDTEND:${f(l.schedArr)}\nSUMMARY:${l.trainName ?? l.trainNo}: ${l.fromName ?? l.from} → ${l.toName ?? l.to}\nDESCRIPTION:Live status: ${location.origin}/t/${v.token}\nEND:VEVENT`).join('\n');
  const blob = new Blob([`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Nama Rail//EN\n${ev}\nEND:VCALENDAR`], { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'nama-rail-trip.ics'; a.click();
}
