import { useEffect, useRef, useState } from 'react';
import { arrivalText, type ConnectionResult, type Level } from '@nama/engine';
import { api, deleteTripEverywhere, forgetTrip, newestOnly, rememberTrip, TripView, tripSummary } from './api';
import { pretty } from './flow';
import { dayTime, Dict, errText, Lang, LEVEL_UI, noteText } from './i18n';
import { serverSig, simStartFor } from './offline';
import { RouteMap } from './RouteMap';
import { useGps } from './gps';
import { markerLabel, useTracking } from './useTracking';
import { OfflinePanel, OfflineReady, WakeLockToggle } from './OfflinePanel';
import { prefetchRouteTiles, routeSig } from './tiles';
import { Icon } from './Icon';
import { navigate } from './nav';
import { WARN_KEY } from './Tickets';
import { StationBanner } from './StationBanner';
import { CallReminderCard, StationAlarm } from './CallReminder';
import { dueStation } from './arrivalBanner';
import { WeatherWatch } from './WeatherWatch';
import { TrainFacts } from './TrainFacts';
import { TrainCards } from './TripCards';
import { DeleteTrip } from './MyTrips';
import { mapPoints, showRefund, worstChange } from './trip';
import { deviceId } from './device';
import { trainOnTrack } from './track';
import { NextStation } from './NextStation';
import { WhatsAppUpdates } from './WhatsAppUpdates';
import { Tabs, TabPanel } from './Tabs';
import { setHeaderTitle } from './Header';
import { shellText } from './i18n-shell';
import { tripScreenText } from './i18n-tripscreen';
import { ArriveCard, ArrivedCard, downloadIcs, HeadDelay, lv, PushButton, Review, RiskLines, shareFamily, TripStatus, WhatsAppButton } from './TripOverview';
import { StationTimeline } from './TripMap';
import { AddMore, TripTickets } from './TripTickets';
import { TripMore } from './TripMore';
import { RecoveryContent } from './Recovery';
import { Loader } from './Loader';
import './screens-trip.css';

const M = 60_000;
/** Overview, Map, Travel options (continue, go back, stay, refund), Tickets & more (tickets, then the journey tools) */
type TripTab = 'overview' | 'map' | 'options' | 'tickets';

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
  const [tab, setTabState] = useState<TripTab>(() => {
    // `?tab=tickets` (Home's Edit / View ticket) opens that tab (`more`: the same, merged); `?tab=options` the travel
    // options; the family view has only Overview and Map
    const q = new URLSearchParams(location.search).get('tab');
    return q === 'map' ? 'map' : family ? 'overview' : q === 'tickets' || q === 'more' ? 'tickets' : q === 'options' ? 'options' : 'overview';
  });
  // the travel options are asked for (live train lists) only once that tab has been opened
  const [optsSeen, setOptsSeen] = useState(tab === 'options');
  const [optsIndex, setOptsIndex] = useState<number | undefined>(undefined);
  const timelineRef = useRef<HTMLDivElement>(null);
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

  // header: "Fog Mode · Demo" on the demo trip, else the trip's own title (App)
  const demoTitle = view?.demo ? tripScreenText(lang).demoTitle : null;
  useEffect(() => { setHeaderTitle(demoTitle); }, [tab, demoTitle, lang]);
  useEffect(() => () => setHeaderTitle(null), []);

  if (err && !view) return (
    <main><p className="error">{/not found/i.test(err) ? t.notFound : err}</p>
      <button className="secondary" onClick={() => { if (/not found/i.test(err)) forgetTrip(token); navigate('/'); }}><Icon name="back" size={16} />{lang === 'hi' ? 'होम' : 'Home'}</button></main>
  );
  if (!view || !tr) return <main><Loader label={lang === 'hi' ? 'लोड हो रहा है…' : 'Loading…'} /></main>;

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
  // Plan B opens the Travel options tab (the change at risk when there is one); /t/<token>/recovery still works on its own
  const toPlanB = () => { setOptsIndex(hot && worst ? conns.indexOf(worst) : undefined); setOptsSeen(true); setTab('options'); };
  const bannerShown = !family && !!dueStation(arrivals); // within 20 min the banner says it; the card covers 20 to 90 min
  // the train on its track (the line through every station it passes, else straight between stops), pointing the way it goes
  const onTrack = trainOnTrack(view.legs, tr.marker, family ? null : fix);
  const trainAt = tr.marker && { ...tr.marker, label: markerLabel(tr.marker, t, lang), ...(onTrack ? { lat: onTrack.lat, lon: onTrack.lon, km: onTrack.km, bearing: onTrack.bearing, track: onTrack.track } : {}) };
  const onLeg = onTrack && view.legs.find((l) => l.id === onTrack.legId);
  // "Live" only when the train itself is placed from a fresh live position (the same as the map's label); the
  // timetable (even with the feed's delay), GPS and offline are estimates
  const nextLive = !offline && !view.demo && !!onLeg && tr.marker?.kind === 'live';
  const offEta = offline && tr.summary ? { ...(tr.summary.next ? { [tr.summary.next.code]: tr.summary.next.etaAt } : {}), ...(tr.summary.getDown ? { [tr.summary.getDown.code]: tr.summary.getDown.etaAt } : {}) } : undefined;

  const s = shellText(lang), x = tripScreenText(lang);
  const setTab = (k: TripTab, focusId?: string) => {
    setTabState(k);
    if (k === 'options') setOptsSeen(true);
    requestAnimationFrame(() => {
      const el = focusId ? document.getElementById(focusId) : null;
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); else window.scrollTo({ top: 0 });
    });
  };
  const tabs: { id: TripTab; label: string }[] = family ? [{ id: 'overview', label: s.overview }, { id: 'map', label: s.map }]
    : [{ id: 'overview', label: s.overview }, { id: 'map', label: s.map }, { id: 'options', label: x.tabOptions }, { id: 'tickets', label: x.tabTicketsMore }];
  const alertCount = view.alerts.length + tr.localAlerts.length;
  const latestAlert = tr.localAlerts.length ? tr.localAlerts[tr.localAlerts.length - 1] : view.alerts[view.alerts.length - 1];
  // every alert of this trip (the phone's own offline ones first, labelled): the family's list, and kept (hidden) under
  // the owner's "See alerts" card so an offline alert and the server's later one are never both counted
  const alertList = (
    <>
      {tr.localAlerts.slice().reverse().map((a) => (
        <p key={'l' + a.sig} className="alert local" data-sig={a.sig}>{a.kind === 'arrival' ? <Icon name="pin" size={14} /> : <span className="dot" style={{ background: LEVEL_UI[a.to ?? 'green'].color }} />}
          <span>{dayTime(a.time, lang)} · {a.arrival ? arrivalText(a.arrival, lang) : <><b>{LEVEL_UI[a.to ?? 'green'][lang]}</b> · {a.reason}</>} <span className="src-tag">{a.src === 'gps' ? t.posGps : t.posEstimate}</span></span></p>
      ))}
      {view.alerts.slice().reverse().map((a, i) => a.kind === 'arrival'
        ? <p key={i} className="alert" data-sig={serverSig(a)}><Icon name="pin" size={14} /><span>{dayTime(a.time, lang)} · {a.reason}</span></p>
        : <p key={i} className="alert" data-sig={serverSig(a)}><span className="dot" style={{ background: LEVEL_UI[a.to].color }} /><span>{dayTime(a.time, lang)} · <b>{LEVEL_UI[a.to][lang]}</b> · {a.reason}</span></p>)}
    </>
  );
  // the delay for the last train's arrival (offline: the phone's estimate when it is on that train)
  const lastDelay = offline && tr.summary?.legId === last?.id ? tr.summary?.delayMin ?? last?.delayMin : last?.delayMin;
  // Arrived: the last train is in (timetable + the last delay seen) and no change was missed on the way
  const arrived = !!last && now > last.schedArr + (lastDelay ?? 0) * M && !conns.some((c) => c.level === 'red');
  const showMap = tab === 'overview' || tab === 'map';
  // "Travel options from <station>": the change that needs it, else where the trip ends
  const optAt = worst && conns.length ? pretty(view.legs[worst.index]?.toName, worst.at) : pretty(last?.toName, last?.to);
  const delayFor = (l: typeof last) => (offline && tr.summary?.legId === l?.id ? tr.summary?.delayMin ?? l?.delayMin : l?.delayMin);
  const weatherCard = <WeatherWatch weather={view.weather} now={now} t={t} lang={lang} demo={view.demo} firstDep={view.legs[0]?.schedDep} lastArr={last ? last.schedArr + (last.delayMin ?? 0) * M : undefined} />;
  const travelCard = (
    <section className="card travel-opts">
      <h3>{x.travelFrom(optAt)}</h3>
      <p className="small muted">{x.travelSub}</p>
      <button className="secondary wide planb-btn" onClick={toPlanB}><Icon name="swap" size={17} />{planBLabel}<Icon name="arrow" size={17} /></button>
    </section>
  );

  return (
    <main className="live trip-screen">
      {view.demo && <div className="badge">{t.demoBadge}</div>}
      {family && <div className="badge soft"><Icon name="eye" size={14} />{t.familyTitle}</div>}
      {offline && <div className="banner"><Icon name="wifiOff" size={18} /><span>{t.offline}</span></div>}
      {!family && <StationBanner token={token} arrivals={arrivals} lang={lang} />}
      {!family && <StationAlarm token={token} arrivals={arrivals} lang={lang} />}
      {warn.length > 0 && !family && <div className="banner note" role="status"><Icon name="info" size={18} /><span>{warn.join(' ')}</span><button className="x" aria-label="Close" onClick={() => setWarn([])}><Icon name="x" size={16} /></button></div>}
      {isNew && !family && <AddMore view={view} t={t} lang={lang} onAdded={(m) => { if (m) setWarn([m]); load(); }} onDone={() => { setIsNew(false); history.replaceState({}, '', `/t/${token}`); load(); }} />}

      <Tabs items={tabs} value={tab} onChange={(k) => setTab(k)} label={s.tripTabs} idBase="trip" />

      {/* first under the tabs: one map for Overview (preview, "Open map") and the Map tab (large, with its buttons): it keeps the train's place */}
      <div className={`trip-map ${tab === 'map' ? 'full' : 'preview'}`} hidden={!showMap}>
        <RouteMap legs={view.legs} now={now} runningLegId={runningLegId} points={points} train={trainAt} follow lang={lang}
          height={tab === 'map' ? 340 : 196} mode={tab === 'map' ? 'full' : 'preview'} onOpenMap={() => setTab('map')}
          labels={{ openMap: x.openMap, recentre: x.recentre, allStops: x.allStops, offlineTimes: x.offlineTimes }} />
      </div>

      {/* Overview, in order: (1) the map (above), (2) the status card, (3) the train cards, (4) the weather, then the rest */}
      <div className="ov-top" hidden={tab !== 'overview'}>
        <TrainFacts legs={view.legs} t={t} lang={lang} />{/* cancelled / diverted / rescheduled from the live status: first */}
        {offline && <p className="card slim off-line" role="status"><Icon name="wifiOff" size={16} /><span>{x.offlineLine}</span></p>}
        <TripStatus view={view} now={now} t={t} lang={lang} family={family} onTrack={async () => { try { await api.track(token); await load(); } catch (e: any) { setToast(e.message); } }} />
        {view.dataNote && <div className="banner note"><Icon name="info" size={18} /><span>{lang === 'hi' && view.dataNotes?.length ? view.dataNotes.map((c) => noteText(c === 'timetable2016' ? 'tripTimetable2016' : c, '', lang)).join('। ') : view.dataNote}</span></div>}
        {arrived ? <ArrivedCard last={last!} delayMin={lastDelay} lang={lang} />
          : conns.length ? <RiskLines conns={conns} legs={view.legs} token={token} t={t} lang={lang} family={family} last={last} lastDelay={lastDelay} /> : (
          <HeadDelay delayMin={offline ? tr.summary?.delayMin : running?.delayMin} estimate={!!offline} name={view.legs[0]?.trainName} level={view.level} last={last} lastDelay={lastDelay} t={t} lang={lang} />
        )}
        {hot && <div className="planb-hot" style={lv(hotLevel!)}><p className="strong">{x.travelFrom(optAt)}</p><p className="small">{t.planBReady}</p><button className="primary wide planb-btn" onClick={toPlanB}><Icon name="swap" size={17} />{planBLabel}<Icon name="arrow" size={17} /></button></div>}
        {arrived && !family && <Review view={view} t={t} />}
        {next && next.minutesAway <= 90 && !bannerShown && <ArriveCard next={next} t={t} lang={lang} />}
        {srcLabel && <p className="src"><span className={`dot ${offline ? 'grey' : ''}`} />{srcLabel}</p>}
        <TrainCards legs={view.legs} conns={conns} token={token} t={t} lang={lang} family={family} est={offline ? tr.summary : null} />
        {onTrack && onLeg && <NextStation leg={onLeg} on={onTrack} delayMin={offline ? tr.summary?.delayMin ?? onLeg.delayMin : onLeg.delayMin} live={nextLive} eta={offEta} lang={lang} />}
        {offline && tr.summary && <OfflinePanel s={tr.summary} t={t} lang={lang} gpsError={gps.error} simulated={gps.simulated} />}
      </div>

      <TabPanel idBase="trip" id="overview" active={tab === 'overview'}>
        <div className="ov-body">
          {weatherCard}{/* the weather along the route: its own card, never part of the level */}
          {!family && (
            <div className="actions">
              <PushButton token={token} t={t} lang={lang} />
              {/* a call ~15 min before each get-down station, this trip only, off by default */}
              <div id="trip-call"><CallReminderCard token={token} value={view.callReminder} lang={lang} /></div>
              {trackingNow && <div id="trip-wake"><WakeLockToggle t={t} tracking={trackingNow}><OfflineReady view={view} token={token} t={t} lang={lang} /></WakeLockToggle></div>}
              <div className="tiles">
                {familyUrl && <button className="tile" onClick={() => shareFamily(familyUrl, () => setToast(t.copied))}><span className="ib"><Icon name="users" /></span>{t.share}</button>}
                <button className="tile" onClick={() => downloadIcs(view)}><span className="ib"><Icon name="calendar" /></span>{t.calendar}</button>
                <WhatsAppButton code={view.code} t={t} />
              </div>
              {/* a copy of the Travel options tab's way in: next trains, a stay (retiring room first), the refund */}
              {travelCard}
              {/* WhatsApp updates for this trip (Twilio, limited testing), off by default */}
              <WhatsAppUpdates token={token} lang={lang} />
              <label className="toggle card slim"><span><b>{t.help}</b><br /><small className="muted">{t.helpSub}</small></span>
                <input type="checkbox" role="switch" checked={share} onChange={(e) => { setShare(e.target.checked); localStorage.setItem('nama:share', e.target.checked ? '1' : '0'); }} /></label>
              {/* the alerts history lives on the Alerts page now: a count, the latest one, and the way there */}
              <section className="card slim alerts-card" id="trip-alert-list">
                <div className="row"><b>{x.alertsCard(alertCount)}</b><button className="secondary btn-sm" onClick={() => navigate('/alerts')}><Icon name="bell" size={15} />{x.seeAlerts}</button></div>
                <p className="small muted latest">{latestAlert ? <>{x.latest}: {dayTime(latestAlert.time, lang)} · {'sig' in latestAlert && latestAlert.arrival ? arrivalText(latestAlert.arrival, lang) : latestAlert.reason}</> : x.alertsNone}</p>
                <div className="alerts" hidden>{alertList}</div>
              </section>
              {!arrived && <Review view={view} t={t} />}
              {/* this account or phone made the trip: delete it for good (My trips forgets it too) */}
              {view.canDelete && !offline && <DeleteTrip t={t} busy={deleting} onDelete={async () => {
                setDeleting(true);
                try { await deleteTripEverywhere(token); navigate('/'); } catch (e: any) { setToast(errText(e, lang)); setDeleting(false); }
              }} />}
            </div>
          )}
          {family && alertCount > 0 && (
            <details className="card slim alerts"><summary>{lang === 'hi' ? 'अलर्ट' : 'Alerts'} ({alertCount})</summary>{alertList}</details>
          )}
        </div>
      </TabPanel>

      <TabPanel idBase="trip" id="map" active={tab === 'map'}>
        <div ref={timelineRef} className="tl-wrap">
          <StationTimeline legs={view.legs} now={now} delayFor={delayFor} lang={lang} on={onTrack} />
          <p className="small muted tl-note"><Icon name="check" size={14} />{x.timesNote}</p>
        </div>
      </TabPanel>

      {!family && <TabPanel idBase="trip" id="options" active={tab === 'options'}>
        {optsSeen && <RecoveryContent key={optsIndex ?? 'first'} token={token} t={t} lang={lang} index={optsIndex} embedded />}
      </TabPanel>}

      {/* Tickets & more: the tickets first, then the journey tools */}
      {!family && <TabPanel idBase="trip" id="tickets" active={tab === 'tickets'}>
        <TripTickets view={view} t={t} lang={lang} onAdded={(m) => { if (m) setWarn([m]); load(); setTab('overview'); }} />
        <div className="tm-tools">
          <h3>{x.journeyTools}</h3>
          <TripMore view={view} conns={conns} token={token} t={t} lang={lang} tracking={trackingNow}
            onAlerts={() => setTab('overview', 'trip-alerts')} onTransfer={toPlanB} onCalendar={() => downloadIcs(view)} />
        </div>
      </TabPanel>}
      {toast && <div className="toast" onAnimationEnd={() => setToast('')}>{toast}</div>}
    </main>
  );
}
