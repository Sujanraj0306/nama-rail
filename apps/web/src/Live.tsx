import { useEffect, useRef, useState } from 'react';
import { arrivalText, type ArrivalState, type ConnectionResult, type Level, type MonitorState } from '@nama/engine';
import { api, forgetTrip, LegView, rememberTrip, TripView, tripSummary, tripsAdded } from './api';
import { checkedText, countdown, COUNTDOWN_TICK_MS, impossibleChange, istYmd, pretty, riskLine, short, tripTimes } from './flow';
import { dayTime, Dict, errText, Lang, LEVEL_UI, mins, noteText, time } from './i18n';
import { localArrivals, localEvaluate } from './offline';
import { RouteMap, StopList } from './RouteMap';
import { Icon } from './Icon';
import { navigate } from './nav';
import { TrainForm, WARN_KEY } from './Tickets';
import { StationBanner } from './StationBanner';
import { dueStation } from './arrivalBanner';
import { TransferCard } from './TransferCard';
import { WeatherWatch } from './WeatherWatch';
import { waLink } from './contact';
import { deviceId } from './device';
import { loadConfig, useWaEnabled } from './flags';

const M = 60_000;
const lv = (l: Level) => ({ '--lv': LEVEL_UI[l].color, '--lv-tint': LEVEL_UI[l].tint, '--lv-ink': LEVEL_UI[l].ink }) as any;

/** Live status of one trip (also the family's read-only view). */
export function Live({ token, t, lang, family }: { token: string; t: Dict; lang: Lang; family?: boolean }) {
  const [view, setView] = useState<TripView | null>(null);
  const [offline, setOffline] = useState<{ savedAt: number } | null>(null);
  const [err, setErr] = useState('');
  const [fix, setFix] = useState<{ lat: number; lon: number; at: number; speedKmh?: number } | null>(null);
  const [share, setShare] = useState(localStorage.getItem('nama:share') === '1');
  const [isNew, setIsNew] = useState(location.search.includes('new=1'));
  const [warn, setWarn] = useState<string[]>(() => { try { const w = JSON.parse(sessionStorage.getItem(WARN_KEY) ?? 'null'); return w?.token === token ? w.warnings : []; } catch { return []; } });
  const [toast, setToast] = useState('');
  const localState = useRef<MonitorState | undefined>(undefined);
  const localArr = useRef<ArrivalState | undefined>(undefined);
  const device = deviceId(); // the phone's random id (device.ts); crowd positions keep only its first 12 characters

  async function load() {
    try {
      const r = family ? await api.family(token) : await api.trip(token); // family: `token` is the read-only family token
      setView(r.view); setOffline(r.offline ? { savedAt: r.savedAt! } : null); setErr('');
      if (!family) { const s = tripSummary(r.view, pretty); rememberTrip(token, s.title, { firstDep: s.firstDep, lastArr: s.lastArr, demo: s.demo }); }
    } catch (e: any) { setErr(e.message); }
  }
  useEffect(() => { load(); const i = setInterval(load, view?.demo ? 5000 : 30000); return () => clearInterval(i); }, [token, view?.demo]);
  useEffect(() => { if (warn.length) sessionStorage.removeItem(WARN_KEY); }, []);

  // GPS while the page is open (works without internet)
  useEffect(() => {
    if (family || !('geolocation' in navigator)) return;
    const id = navigator.geolocation.watchPosition((p) => setFix({ lat: p.coords.latitude, lon: p.coords.longitude, at: Date.now(), speedKmh: p.coords.speed != null ? p.coords.speed * 3.6 : undefined }), () => {}, { enableHighAccuracy: true, maximumAge: 60_000, timeout: 30_000 });
    return () => navigator.geolocation.clearWatch(id);
  }, [family]);

  // Opt-in anonymous position sharing, every 2 minutes
  useEffect(() => {
    if (!share || !fix || !view || offline || view.demo) return;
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
  if (!view) return <main><div className="skeleton" /></main>;

  // offline: re-run the engine on the phone
  let conns: ConnectionResult[] = view.connections;
  let now = view.now, progress: number | undefined, runningLegId: string | undefined, srcLabel = '';
  let arrivals = view.arrivals; // "your station is coming": the server's view, or offline the phone's GPS estimate
  const running = view.legs.find((l) => now >= l.schedDep && now <= l.schedArr + (l.delayMin ?? 0) * 60_000 + 3_600_000);
  runningLegId = running?.id;
  if (offline) {
    const r = localEvaluate(view, Date.now(), offline.savedAt, fix, localState.current);
    localState.current = r.state; conns = r.result.connections; now = r.now; progress = r.progress; runningLegId = r.runningLegId;
    srcLabel = r.source === 'gps' ? t.source.gps : t.source.estimate;
    for (const a of r.alerts) navigator.serviceWorker?.ready.then((reg) => reg.showNotification(`Nama Rail · ${LEVEL_UI[a.to][lang]}`, { body: a.reason, tag: 'nama-local', icon: '/icon-192.png' })).catch(() => {});
    // "your station is coming", from GPS; same tag as the server's push for that station, so never shown twice
    const ar = localArrivals(view, r, fix, localArr.current); localArr.current = ar.state; arrivals = ar.arrivals;
    for (const a of ar.alerts) navigator.serviceWorker?.ready.then((reg) => reg.showNotification(`${a.name} · ${a.minutes} ${lang === 'hi' ? 'मिनट' : 'min'}`, { body: arrivalText(a, lang), tag: `nama-/t/${token}?arrive=${a.code}`, icon: '/icon-192.png' })).catch(() => {});
  } else if (running) {
    const age = running.dataAt ? Math.round((Date.now() - running.dataAt) / 60000) : undefined;
    srcLabel = `${(t.source as any)[running.source ?? 'feed'] ?? running.source}${age !== undefined && !view.demo ? ` · ${age} ${t.minAgo}` : ''}`;
  }
  const focus = conns.find((c) => !c.dependsOnPlanB && c.level !== 'green') ?? conns[0];
  const junctions = conns.map((c) => ({ code: c.at, color: LEVEL_UI[c.level].color }));
  const familyUrl = view.family ? `${location.origin}/f/${view.family}` : ''; // read-only token, never the trip token
  const title = tripSummary(view, pretty).title.replace(/^Demo: /, '');
  const next = arrivals?.[0];
  const bannerShown = !family && !!dueStation(arrivals); // within 20 min the banner says it; the card covers 20 to 90 min

  return (
    <main className="live">
      {view.demo && <div className="badge">{t.demoBadge}</div>}
      {family && <div className="badge soft"><Icon name="eye" size={14} />{t.familyTitle}</div>}
      {offline && <div className="banner"><Icon name="wifiOff" size={18} /><span>{t.offline}</span></div>}
      {!family && <StationBanner token={token} arrivals={arrivals} lang={lang} />}
      {warn.length > 0 && !family && <div className="banner note" role="status"><Icon name="info" size={18} /><span>{warn.join(' ')}</span><button className="x" aria-label="Close" onClick={() => setWarn([])}><Icon name="x" size={16} /></button></div>}
      {isNew && !family && <AddMore view={view} t={t} lang={lang} onAdded={(m) => { if (m) setWarn([m]); load(); }} onDone={() => { setIsNew(false); history.replaceState({}, '', `/t/${token}`); load(); }} />}

      <div className="live-grid">
        <div className="col">
          <h2 className="trip-h">{title}</h2>
          <TripStatus view={view} now={now} t={t} lang={lang} family={family} onTrack={async () => { try { await api.track(token); await load(); } catch (e: any) { setToast(e.message); } }} />
          {view.dataNote && <div className="banner note"><Icon name="info" size={18} /><span>{lang === 'hi' && view.dataNotes?.length ? view.dataNotes.map((c) => noteText(c === 'timetable2016' ? 'tripTimetable2016' : c, '', lang)).join('। ') : view.dataNote}</span></div>}
          {conns.length ? <RiskLines conns={conns} legs={view.legs} token={token} t={t} lang={lang} family={family} /> : (
            <section className="level" style={lv(view.level)}><h1>{running?.delayMin ? mins(running.delayMin, lang) + (lang === 'hi' ? ' देर' : ' late') : LEVEL_UI.green[lang]}</h1><p>{view.legs[0]?.trainName}</p></section>
          )}
          <WeatherWatch weather={view.weather} now={now} t={t} lang={lang} />{/* weather watch: its own line, never part of the level */}
          {next && next.minutesAway <= 90 && !bannerShown && <p className="card slim arrive"><Icon name="pin" size={18} /><span><small className="over">{t.gettingDown}</small><br />{arrivalText({ name: next.name, minutes: next.minutesAway, final: next.final }, lang)}</span></p>}
          {srcLabel && <p className="src"><span className={`dot ${offline ? 'grey' : ''}`} />{srcLabel}</p>}
        </div>

        <div className="mapwrap">
          <RouteMap legs={view.legs} now={now} progress={progress} runningLegId={runningLegId} junctions={junctions} estimated={!!offline} />
          {offline && running && <StopList leg={running} now={now} />}
        </div>

        <div className="col">
          <Timeline legs={view.legs} conns={conns} t={t} lang={lang} />
          {!family && (
            <div className="actions">
              {focus && focus.level !== 'green' && <button className="primary wide" onClick={() => navigate(`/t/${token}/recovery`)}>{t.options}<Icon name="arrow" size={17} /></button>}
              <div className="tiles">
                <PushButton token={token} t={t} />
                {familyUrl && <button className="tile" onClick={async () => { try { await (navigator.share ? navigator.share({ title: 'Nama Rail', url: familyUrl }) : navigator.clipboard.writeText(familyUrl)); setToast(t.copied); } catch {} }}><span className="ib"><Icon name="users" /></span>{t.share}</button>}
                <button className="tile" onClick={() => downloadIcs(view)}><span className="ib"><Icon name="calendar" /></span>{t.calendar}</button>
                <WhatsAppButton code={view.code} t={t} />
              </div>
              <label className="toggle card slim"><span><b>{t.help}</b><br /><small className="muted">{t.helpSub}</small></span>
                <input type="checkbox" checked={share} onChange={(e) => { setShare(e.target.checked); localStorage.setItem('nama:share', e.target.checked ? '1' : '0'); }} /></label>
              <Review view={view} t={t} />
            </div>
          )}
          {view.alerts.length > 0 && (
            <details className="card slim"><summary>{lang === 'hi' ? 'अलर्ट' : 'Alerts'} ({view.alerts.length})</summary>
              {view.alerts.slice().reverse().map((a, i) => a.kind === 'arrival'
                ? <p key={i} className="alert"><Icon name="pin" size={14} /><span>{dayTime(a.time, lang)} · {a.reason}</span></p>
                : <p key={i} className="alert"><span className="dot" style={{ background: LEVEL_UI[a.to].color }} /><span>{dayTime(a.time, lang)} · <b>{LEVEL_UI[a.to][lang]}</b> · {a.reason}</span></p>)}
            </details>
          )}
        </div>
      </div>
      {toast && <div className="toast" onAnimationEnd={() => setToast('')}>{toast}</div>}
    </main>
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

/** After a new ticket: is this the whole trip? Add the next train by PNR, or by train number (new trip merged into this one). */
function AddMore({ view, t, lang, onAdded, onDone }: { view: TripView; t: Dict; lang: Lang; onAdded: (warning: string) => void; onDone: () => void }) {
  const [adding, setAdding] = useState(false);
  const [byNumber, setByNumber] = useState(!view.legs.some((l) => l.pnr));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const last = view.legs[view.legs.length - 1];
  if (!adding) return (
    <section className="card accent"><h3>{t.whole}</h3><p className="muted">{t.wholeSub}</p>
      <button className="secondary wide" onClick={onDone}>{t.yesWhole}</button>
      <button className="primary wide" onClick={() => setAdding(true)}>{t.change}<Icon name="plus" size={17} /></button></section>
  );
  async function run(fn: () => Promise<string>) {
    setBusy(true); setMsg('');
    try { const m = await fn(); setText(''); setAdding(false); onAdded(m); } catch (e: any) { setMsg(errText(e, lang)); } finally { setBusy(false); }
  }
  return (
    <section className="card accent"><h3>{t.addNext}</h3>
      {byNumber ? (
        <TrainForm t={t} lang={lang} busy={busy} initial={{ date: last ? istYmd(last.schedArr) : undefined, from: last ? { code: last.to, name: last.toName ?? last.to } : null }}
          onSubmit={(x) => run(async () => {
            const c = await api.create({ trains: [x], lang });
            let m;
            try { m = await api.merge(view.token, c.token); } // the new train joins this trip
            catch (e) { tripsAdded(c, `${pretty(x.from)} → ${pretty(x.to)}`, 'train'); throw e; } // keep it as its own trip in My trips
            forgetTrip(c.token);
            return m.warnings.join(' ');
          })} />
      ) : <>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="PNR …" />
        <button className="primary wide" disabled={busy || !text.trim()} onClick={() => run(async () => (await api.addLegs(view.token, text)).warnings.join(' '))}>{busy ? '…' : t.addNext}</button>
      </>}
      <button className="link small" onClick={() => { setByNumber(!byNumber); setMsg(''); }}>{byNumber ? t.orByPnr : t.orByNumber}</button>
      {msg && <p className="small">{msg}</p>}
    </section>
  );
}

function Timeline({ legs, conns, t, lang }: { legs: LegView[]; conns: ConnectionResult[]; t: Dict; lang: Lang }) {
  return (
    <section className="card timeline">
      {legs.map((l, i) => {
        const c = conns[i];
        return (
          <div key={l.id} className="leg">
            <div className="row">
              <div><div className="name">{l.trainName ?? l.trainNo}</div><div className="muted small">{l.trainNo}{l.pnr ? ` · PNR ${l.pnr}` : ''}</div></div>
              {/* no reading is not "on time": a grey pill that says so */}
              <div className={`delay ${l.cancelled ? 'bad' : l.delayMin === undefined ? 'unknown' : l.delayMin > 15 ? 'late' : 'ok'}`}>{l.cancelled ? t.cancelled : l.delayMin === undefined ? t.noLive : l.delayMin <= 0 ? (lang === 'hi' ? 'समय पर' : 'on time') : '+' + mins(l.delayMin, lang)}</div>
            </div>
            <div className="when"><span>{short(l.fromName, l.from)}</span><span>{dayTime(l.schedDep, lang)}</span><span>{short(l.toName, l.to)}</span><span>{dayTime(l.schedArr, lang)}</span></div>
            {(l.scheduleSource || l.checkedAt) && (
              <div className="leg-src small">
                {l.scheduleSource && <span className={`src-tag ${l.scheduleSource}`}>{t.schedSrc[l.scheduleSource] ?? l.scheduleSource}</span>}
                {l.checkedAt && <span className="muted">{t.schedSrc.live} · {checkedText(l.checkedAt, Date.now(), (x) => time(x, lang), lang)}</span>}
              </div>
            )}
            <TrackRecord trainNo={l.trainNo} t={t} lang={lang} />
            {c && (
              <div className="chip" style={{ color: LEVEL_UI[c.level].ink, background: LEVEL_UI[c.level].tint }}>
                <span className="dot" style={{ background: LEVEL_UI[c.level].color }} />
                {short(l.toName, c.at)} · {impossibleChange(c) ? t.diffCities : c.marginMin >= 0 ? mins(c.marginMin, lang) + (lang === 'hi' ? ' बचा' : ' to spare') : (lang === 'hi' ? `लगभग ${mins(-c.marginMin, lang)} कम` : `about ${mins(-c.marginMin)} short`)}{c.dependsOnPlanB ? ` · ${t.planB}` : ''}
              </div>
            )}
            {/* a change between two different stations by road: distance, time, approx. fares, directions (Group 4) */}
            {c?.transfer && <TransferCard tr={c.transfer} t={t} lang={lang} />}
          </div>
        );
      })}
    </section>
  );
}

function TrackRecord({ trainNo, t, lang }: { trainNo: string; t: Dict; lang: Lang }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => { api.record(trainNo).then(setR).catch(() => {}); }, [trainNo]);
  if (!r?.runs) return null;
  const col = (d: number) => (d <= 15 ? '#16A34A' : d <= 60 ? '#D97706' : d <= 120 ? '#EA580C' : '#DC2626');
  return (
    <div className="record small">
      <span className="muted">{t.record}: </span>{t.recordLine(mins(r.typicalDelayMin, lang), r.onTime, r.runs)}{r.rating ? <> · <Icon name="star" size={12} fill /> {r.rating}</> : ''}{r.sample ? ` · ${t.sample}` : ''}
      <div className="dots">{r.last.map((d: number, i: number) => <span key={i} style={{ background: col(d) }} />)}</div>
    </div>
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
