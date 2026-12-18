import { useEffect, useRef, useState } from 'react';
import { arrivalText, type ArrivalState, type ConnectionResult, type MonitorState } from '@nama/engine';
import { api, forgetTrip, LegView, myTrips, rememberTrip, TripView } from './api';
import { dayTime, dict, Lang, LEVEL_UI, mins, time } from './i18n';
import { localArrivals, localEvaluate } from './offline';
import { RouteMap, StopList } from './RouteMap';
import { Icon } from './Icon';
// web-account unit: sign-in, menu, WhatsApp pop-up, privacy, station banner
import { Login } from './Login';
import { AccountMenu } from './Menu';
import { Onboarding } from './Onboarding';
import { Privacy } from './Privacy';
import { StationBanner } from './StationBanner';
import { acct } from './i18n-account';

// ---------- tiny router
export function navigate(to: string) { history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }
function usePath() { const [p, setP] = useState(location.pathname); useEffect(() => { const f = () => setP(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []); return p; }
function useLang(): [Lang, (l: Lang) => void] { const [l, setL] = useState<Lang>((localStorage.getItem('nama:lang') as Lang) ?? 'en'); return [l, (x) => { localStorage.setItem('nama:lang', x); setL(x); }]; }

export default function App() {
  const path = usePath();
  const [lang, setLang] = useLang();
  const t = dict(lang);
  const m = path.match(/^\/(t|f)\/([A-Za-z0-9]+)(\/recovery)?/);
  return (
    <div className="shell">
      <header className="top"><div className="top-in">
        <a className="logo" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}><span className="mark"><Icon name="train" size={17} /></span><span>Nama <b>Rail</b></span></a>
        <div className="top-actions">
          <button className="lang" onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}>{lang === 'en' ? 'हिंदी' : 'English'}</button>
          <AccountMenu lang={lang} />
        </div>
      </div></header>
      {path === '/login' && <Login lang={lang} />}
      {path === '/privacy' && <Privacy lang={lang} />}
      {!m && path !== '/login' && path !== '/privacy' && <Home t={t} lang={lang} />}
      {m && m[1] === 't' && !m[3] && <Live token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 't' && m[3] && <Recovery token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 'f' && <Live token={m[2]} t={t} lang={lang} family />}
      <Onboarding lang={lang} />
      {path !== '/privacy' && <footer className="foot"><a href="/privacy" onClick={(e) => { e.preventDefault(); navigate('/privacy'); }}>{acct(lang).privacy}</a><span>{acct(lang).footer}</span></footer>}
    </div>
  );
}

// ---------- Home: add a trip
function Home({ t, lang }: { t: ReturnType<typeof dict>; lang: Lang }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const trips = myTrips();
  async function go(demo = false) {
    setBusy(true); setErr('');
    try {
      const r = await api.create(demo ? { demo: true, lang } : { text, lang });
      rememberTrip(r.token, demo ? 'Demo: Delhi → Darbhanga' : text.slice(0, 40));
      if (!demo) window.dispatchEvent(new Event('nama:ticket-added')); // WhatsApp pop-up after the first ticket (signed in)
      navigate(`/t/${r.token}${demo ? '' : '?new=1'}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <main className="home">
      <section className="hero">
        <span className="eyebrow"><Icon name="shield" size={14} />{t.eyebrow}</span>
        <h1 className="tagline">{t.tagline}</h1>
        <p className="lede">{t.lede}</p>
        <ul className="points">{t.points.map((x, i) => <li key={x}><span className="tick"><Icon name={['bell', 'wifiOff', 'undo'][i]} size={16} /></span>{x}</li>)}</ul>
      </section>
      <section className="panel">
        <div className="card">
          <h2>{t.paste}</h2>
          <p className="muted">{t.pasteHint}</p>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="PNR: 24xxxxxx91, Trn: 12xxx, DOJ: 24-12-26 …" />
          <button className="primary wide" disabled={busy || !text.trim()} onClick={() => go()}>{busy ? '…' : t.addTrip}</button>
          {err && <p className="error">{err}</p>}
        </div>
        <div className="or">{t.or}</div>
        <button className="secondary wide" disabled={busy} onClick={() => go(true)}><Icon name="play" size={15} fill />{t.demo}</button>
        <p className="muted center small">{t.demoHint}</p>
        {trips.length > 0 && (
          <div className="trips">
            <h3>{t.myTrips}</h3>
            {trips.map((x) => (
              <div className="row card slim" key={x.token}>
                <a href={`/t/${x.token}`} onClick={(e) => { e.preventDefault(); navigate(`/t/${x.token}`); }}><Icon name="ticket" size={16} /><span>{x.title || x.token}</span></a>
                <button className="link" onClick={() => { forgetTrip(x.token); navigate('/'); }}>{t.remove}</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

// ---------- Live status
function useDevice() { const k = 'nama:device'; let d = localStorage.getItem(k); if (!d) { d = Math.random().toString(36).slice(2, 12); localStorage.setItem(k, d); } return d; }

function Live({ token, t, lang, family }: { token: string; t: ReturnType<typeof dict>; lang: Lang; family?: boolean }) {
  const [view, setView] = useState<TripView | null>(null);
  const [offline, setOffline] = useState<{ savedAt: number } | null>(null);
  const [err, setErr] = useState('');
  const [fix, setFix] = useState<{ lat: number; lon: number; at: number; speedKmh?: number } | null>(null);
  const [share, setShare] = useState(localStorage.getItem('nama:share') === '1');
  const [isNew, setIsNew] = useState(location.search.includes('new=1'));
  const [toast, setToast] = useState('');
  const localState = useRef<MonitorState | undefined>(undefined);
  const localArr = useRef<ArrivalState | undefined>(undefined);
  const lastLevel = useRef<string>('');
  const device = useDevice();

  async function load() {
    try {
      const r = await api.trip(token);
      setView(r.view); setOffline(r.offline ? { savedAt: r.savedAt! } : null); setErr('');
      if (!family) rememberTrip(token, `${r.view.legs[0]?.fromName ?? r.view.legs[0]?.from} → ${r.view.legs.at(-1)?.toName ?? r.view.legs.at(-1)?.to}`);
    } catch (e: any) { setErr(e.message); }
  }
  useEffect(() => { load(); const i = setInterval(load, view?.demo ? 5000 : 30000); return () => clearInterval(i); }, [token, view?.demo]);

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

  if (err && !view) return <main><p className="error">{err}</p><button className="secondary" aria-label="Home" onClick={() => navigate('/')}><Icon name="back" size={16} /></button></main>;
  if (!view) return <main><div className="skeleton" /></main>;

  // offline: re-run the engine on the phone
  let conns: ConnectionResult[] = view.connections;
  let level = view.level;
  let now = view.now, progress: number | undefined, runningLegId: string | undefined, srcLabel = '';
  let arrivals = view.arrivals; // "your station is coming" banner: the server's view, or offline the phone's GPS estimate
  const running = view.legs.find((l) => now >= l.schedDep && now <= l.schedArr + (l.delayMin ?? 0) * 60_000 + 3_600_000);
  runningLegId = running?.id;
  if (offline) {
    const r = localEvaluate(view, Date.now(), offline.savedAt, fix, localState.current);
    localState.current = r.state; conns = r.result.connections; level = r.result.level; now = r.now; progress = r.progress; runningLegId = r.runningLegId;
    srcLabel = r.source === 'gps' ? t.source.gps : t.source.estimate;
    for (const a of r.alerts) navigator.serviceWorker?.ready.then((reg) => reg.showNotification(`Nama Rail · ${LEVEL_UI[a.to][lang]}`, { body: a.reason, tag: 'nama-local', icon: '/icon-192.png' })).catch(() => {});
    // "your station is coming", from GPS; same tag as the server's push for that station, so never shown twice
    const ar = localArrivals(view, r, fix, localArr.current); localArr.current = ar.state; arrivals = ar.arrivals;
    for (const a of ar.alerts) navigator.serviceWorker?.ready.then((reg) => reg.showNotification(`🚉 ${a.name} · ${a.minutes} ${lang === 'hi' ? 'मिनट' : 'min'}`, { body: arrivalText(a, lang), tag: `nama-/t/${token}?arrive=${a.code}`, icon: '/icon-192.png' })).catch(() => {});
  } else if (running) {
    const age = running.dataAt ? Math.round((Date.now() - running.dataAt) / 60000) : undefined;
    srcLabel = `${(t.source as any)[running.source ?? 'feed'] ?? running.source}${age !== undefined && !view.demo ? ` · ${age} ${t.minAgo}` : ''}`;
  }
  if (level !== lastLevel.current) lastLevel.current = level;
  const focus = conns.find((c) => !c.dependsOnPlanB && c.level !== 'green') ?? conns[0];
  const ui = LEVEL_UI[level];
  const junctions = conns.map((c) => ({ code: c.at, color: LEVEL_UI[c.level].color }));
  const familyUrl = `${location.origin}/f/${token}`;

  const lv = (l: keyof typeof LEVEL_UI) => ({ '--lv': LEVEL_UI[l].color, '--lv-tint': LEVEL_UI[l].tint, '--lv-ink': LEVEL_UI[l].ink }) as any;
  return (
    <main className="live">
      {view.demo && <div className="badge">{t.demoBadge}</div>}
      {family && <div className="badge soft"><Icon name="eye" size={14} />{t.familyTitle}</div>}
      {offline && <div className="banner"><Icon name="wifiOff" size={18} /><span>{t.offline}</span></div>}
      {!family && <StationBanner token={token} arrivals={arrivals} lang={lang} />}
      {isNew && !family && <AddMore token={token} t={t} onDone={() => { setIsNew(false); history.replaceState({}, '', `/t/${token}`); load(); }} />}

      <div className="live-grid">
        <div className="col">
          {focus ? (
            <section className="level" style={lv(focus.level)}>
              <small>{t.connAt.toUpperCase()} {(view.legs.find((l) => l.to === focus.at)?.toName ?? focus.at).toUpperCase()}</small>
              <h1>{LEVEL_UI[focus.level][lang]}</h1>
              <p>{focus.reason}</p>
              <p className="strong">{lang === 'hi' ? LEVEL_UI[focus.level].hiLine : LEVEL_UI[focus.level].enLine}{focus.decideBy ? ` ${t.decideBy} ${time(focus.decideBy)}.` : ''}</p>
              <div className="metric"><b>{mins(Math.abs(focus.marginMin))}</b>{focus.marginMin >= 0 ? t.spare : t.short}</div>
            </section>
          ) : (
            <section className="level" style={lv(level)}><h1>{running?.delayMin ? mins(running.delayMin) + (lang === 'hi' ? ' देर' : ' late') : LEVEL_UI.green[lang]}</h1><p>{view.legs[0]?.trainName}</p></section>
          )}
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
                <button className="tile" onClick={async () => { try { await (navigator.share ? navigator.share({ title: 'Nama Rail', url: familyUrl }) : navigator.clipboard.writeText(familyUrl)); setToast(t.copied); } catch {} }}><span className="ib"><Icon name="users" /></span>{t.share}</button>
                <button className="tile" onClick={() => downloadIcs(view)}><span className="ib"><Icon name="calendar" /></span>{t.calendar}</button>
                <WhatsAppButton code={view.code} t={t} />
              </div>
              <label className="toggle card slim"><span><b>{t.help}</b><br /><small className="muted">{t.helpSub}</small></span>
                <input type="checkbox" checked={share} onChange={(e) => { setShare(e.target.checked); localStorage.setItem('nama:share', e.target.checked ? '1' : '0'); }} /></label>
              <Review view={view} t={t} />
            </div>
          )}
          {view.alerts.length > 0 && (
            <details className="card slim"><summary>Alerts ({view.alerts.length})</summary>
              {view.alerts.slice().reverse().map((a, i) => <p key={i} className="alert"><span className="dot" style={{ background: LEVEL_UI[a.to].color }} /><span>{dayTime(a.time)} · <b>{LEVEL_UI[a.to][lang]}</b> · {a.reason}</span></p>)}
            </details>
          )}
        </div>
      </div>
      {toast && <div className="toast" onAnimationEnd={() => setToast('')}>{toast}</div>}
    </main>
  );
}

function AddMore({ token, t, onDone }: { token: string; t: ReturnType<typeof dict>; onDone: () => void }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  if (!adding) return (
    <section className="card accent"><h3>{t.whole}</h3><p className="muted">{t.wholeSub}</p>
      <button className="secondary wide" onClick={onDone}>{t.yesWhole}</button>
      <button className="primary wide" onClick={() => setAdding(true)}>{t.change}<Icon name="plus" size={17} /></button></section>
  );
  return (
    <section className="card accent"><h3>{t.addNext}</h3>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="PNR …" />
      <button className="primary wide" disabled={busy || !text.trim()} onClick={async () => {
        setBusy(true); setMsg('');
        try { const r = await api.addLegs(token, text); setText(''); setMsg(r.warnings.join(' ')); setAdding(false); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
      }}>{busy ? '…' : t.addNext}</button>
      {msg && <p className="small">{msg}</p>}
    </section>
  );
}

function Timeline({ legs, conns, t, lang }: { legs: LegView[]; conns: ConnectionResult[]; t: ReturnType<typeof dict>; lang: Lang }) {
  return (
    <section className="card timeline">
      {legs.map((l, i) => {
        const c = conns[i];
        return (
          <div key={l.id} className="leg">
            <div className="row">
              <div><div className="name">{l.trainName ?? l.trainNo}</div><div className="muted small">{l.trainNo}{l.pnr ? ` · PNR ${l.pnr}` : ''}</div></div>
              <div className={`delay ${l.cancelled ? 'bad' : (l.delayMin ?? 0) > 15 ? 'late' : 'ok'}`}>{l.cancelled ? 'Cancelled' : l.delayMin === undefined ? '—' : l.delayMin <= 0 ? (lang === 'hi' ? 'समय पर' : 'on time') : '+' + mins(l.delayMin)}</div>
            </div>
            <div className="when"><span>{l.fromName ?? l.from}</span><span>{dayTime(l.schedDep)}</span><span>{l.toName ?? l.to}</span><span>{dayTime(l.schedArr)}</span></div>
            <TrackRecord trainNo={l.trainNo} t={t} />
            {c && (
              <div className="chip" style={{ color: LEVEL_UI[c.level].ink, background: LEVEL_UI[c.level].tint }}>
                <span className="dot" style={{ background: LEVEL_UI[c.level].color }} />
                {l.toName ?? c.at} · {c.marginMin >= 0 ? mins(c.marginMin) + (lang === 'hi' ? ' बचा' : ' to spare') : (lang === 'hi' ? `लगभग ${mins(-c.marginMin)} कम` : `about ${mins(-c.marginMin)} short`)}{c.dependsOnPlanB ? ` · ${t.planB}` : ''}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function TrackRecord({ trainNo, t }: { trainNo: string; t: ReturnType<typeof dict> }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => { api.record(trainNo).then(setR).catch(() => {}); }, [trainNo]);
  if (!r?.runs) return null;
  const col = (d: number) => (d <= 15 ? '#16A34A' : d <= 60 ? '#D97706' : d <= 120 ? '#EA580C' : '#DC2626');
  return (
    <div className="record small">
      <span className="muted">{t.record}: </span>usually {mins(r.typicalDelayMin)} late · on time {r.onTime}/{r.runs}{r.rating ? <> · <Icon name="star" size={12} fill /> {r.rating}</> : ''}{r.sample ? ' · sample' : ''}
      <div className="dots">{r.last.map((d: number, i: number) => <span key={i} style={{ background: col(d) }} />)}</div>
    </div>
  );
}

function PushButton({ token, t }: { token: string; t: ReturnType<typeof dict> }) {
  const [on, setOn] = useState(localStorage.getItem('nama:push:' + token) === '1');
  const [msg, setMsg] = useState('');
  async function enable() {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) { setMsg(t.install); return; }
      const perm = await Notification.requestPermission(); if (perm !== 'granted') return;
      const { vapidPublic } = await api.config();
      const reg = await navigator.serviceWorker.ready;
      if (vapidPublic) {
        const key = Uint8Array.from(atob(vapidPublic.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((vapidPublic.length + 3) % 4)), (c) => c.charCodeAt(0));
        const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
        await api.push(token, sub.toJSON());
      }
      localStorage.setItem('nama:push:' + token, '1'); setOn(true);
    } catch (e: any) { setMsg(e.message); }
  }
  return <>{on ? <div className="btn tile on"><span className="ib"><Icon name="check" /></span>{t.alertsOn}</div> : <button className="tile" onClick={enable}><span className="ib"><Icon name="bell" /></span>{t.alerts}</button>}{msg && <p className="small muted note">{msg}</p>}</>;
}

function WhatsAppButton({ code, t }: { code: string; t: ReturnType<typeof dict> }) {
  const [num, setNum] = useState('');
  useEffect(() => { api.config().then((c) => setNum(c.whatsapp)).catch(() => {}); }, []);
  if (!num) return null;
  return <a className="btn tile wa" href={`https://wa.me/${num.replace(/\D/g, '')}?text=${encodeURIComponent(code)}`} target="_blank" rel="noopener"><span className="ib"><Icon name="message" /></span>{t.whatsapp}</a>;
}

function Review({ view, t }: { view: TripView; t: ReturnType<typeof dict> }) {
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
      <div className="tags">{TAGS.map((x) => <button key={x} className={tags.includes(x) ? 'tag on' : 'tag'} onClick={() => setTags(tags.includes(x) ? tags.filter((y) => y !== x) : [...tags, x])}>{x}</button>)}</div>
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

// ---------- Recovery
function Recovery({ token, t, lang }: { token: string; t: ReturnType<typeof dict>; lang: Lang }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'on' | 'back' | 'stay' | 'refund'>('on');
  const [, force] = useState(0);
  useEffect(() => { api.recovery(token).then((x) => setR({ ...x, fetchedAt: Date.now() })).catch((e) => setErr(e.message)); const i = setInterval(() => force((x) => x + 1), 1000); return () => clearInterval(i); }, [token]);
  // Hotels for a new station are looked up in the background (up to a minute or two); ask again until they arrive.
  useEffect(() => {
    if (!r?.stay?.hotelsPending) return;
    const i = setInterval(() => api.hotels(r.at, r.stay.night).then((h) => { if (!h.pending) setR((x: any) => ({ ...x, stay: { ...x.stay, hotels: h.hotels, hotelsPending: false } })); }).catch(() => {}), 5000);
    return () => clearInterval(i);
  }, [r?.stay?.hotelsPending]);
  if (err) return <main className="recovery"><p className="error">{err}</p></main>;
  if (!r) return <main className="recovery"><div className="skeleton" /></main>;
  if (r.none) return <main className="recovery"><p className="card slim">All connections are on track.</p></main>;
  const tripNow = (r.now ?? Date.now()) + (Date.now() - r.fetchedAt) * (r.speed ?? 1);
  const left = r.refund.deadline ? Math.max(0, Math.min(3 * 3.6e6, r.refund.deadline - tripNow)) : 0;
  const hms = (ms: number) => `${Math.floor(ms / 3.6e6)}:${String(Math.floor((ms % 3.6e6) / 6e4)).padStart(2, '0')}:${String(Math.floor((ms % 6e4) / 1000)).padStart(2, '0')}`;
  const Train = ({ o }: { o: any }) => (
    <div className="card slim">
      <div className="row"><b>{time(o.dep)} · {o.trainName}</b>{o.trainNo !== 'SAMPLE' && <span className="muted small">{o.trainNo}</span>}</div>
      <div className="small muted">{o.from} → {o.to} · arrives {dayTime(o.arr)}</div>
      {o.fares && <div className="fares">{Object.entries(o.fares).map(([k, v]) => <span key={k} className="fare">{k} ₹{String(v)}{o.seats?.[k] ? ` · ${o.seats[k]}` : ''}</span>)}</div>}
    </div>
  );
  return (
    <main className="recovery">
      <button className="link" onClick={() => navigate(`/t/${token}`)}><Icon name="back" size={16} />{lang === 'hi' ? 'वापस' : 'Back'}</button>
      <h2>{lang === 'hi' ? `${r.atName} पर आपके विकल्प` : `Your options at ${r.atName}`}</h2>
      {r.sample && <div className="badge">{t.demoBadge}</div>}
      {r.summary && <p className="card slim planb">{r.summary}</p>}
      <div className="tabs">
        {([['on', 'train', t.continue], ['back', 'undo', t.goBack], ['stay', 'bed', t.stay], ['refund', 'rupee', t.refund]] as const).map(([k, ic, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><Icon name={ic} size={16} />{l}</button>)}
      </div>
      {tab === 'on' && <>
        <p className="small card slim"><b>{t.leaveToday}:</b> {r.todayRule}<br /><b>{t.leaveTomorrow}:</b> {r.tatkal}</p>
        {r.onward.length ? r.onward.map((o: any, i: number) => <Train key={i} o={o} />) : <p className="muted">No trains found from the live source. Check IRCTC directly.</p>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener">{t.book}<Icon name="external" size={15} /></a>
      </>}
      {tab === 'back' && <>{r.back.length ? r.back.map((o: any, i: number) => <Train key={i} o={o} />) : <p className="muted">No return trains found from the live source.</p>}
        <a className="primary btn" href="https://www.irctc.co.in/nget/train-search" target="_blank" rel="noopener">{t.book}<Icon name="external" size={15} /></a></>}
      {tab === 'stay' && <>
        <a className="card slim accent btn-card" href={r.stay.retiringRoomUrl} target="_blank" rel="noopener"><span className="row"><b>{t.retiring}</b><Icon name="external" size={16} /></span><span className="small muted">Inside the station · booked with your PNR</span></a>
        <h3>{t.hotels}</h3>
        <RouteMap legs={[]} now={0} junctions={[]} height={200} pins={r.stay.hotels.map((h: any, i: number) => ({ lat: h.lat, lon: h.lon, label: String(i + 1), color: '#1667F2', href: h.bookingUrl }))} />
        {r.stay.hotels.length ? r.stay.hotels.map((h: any, i: number) => (
          <div className="card slim" key={i}><div className="row"><b>{i + 1} · {h.name}</b><span className="small muted">{h.distM} m · {h.walkMin} min walk</span></div>
            <div className="small"><a href={h.bookingUrl} target="_blank" rel="noopener">Price on Booking.com</a> · <a href={h.mmtUrl} target="_blank" rel="noopener">MakeMyTrip</a></div></div>
        )) : <p className="muted">{r.stay.hotelsPending ? t.hotelsWait : t.hotelsNone}</p>}
        <p className="small muted">{r.stay.note}</p>
      </>}
      {tab === 'refund' && <>
        <section className="card center"><small className="over">{t.fileWithin}</small><div className="countdown">{hms(left)}</div><small className="muted">3 h from the first train's arrival</small></section>
        <ol className="card">{r.refund.steps.map((s: string) => <li key={s}>{s}</li>)}</ol>
        <p className="small card slim">This refund needs the two PNRs to be linked as a connecting journey on IRCTC. Tickets from some third-party apps can't use this reason.</p>
        <a className="primary btn" href={r.refund.url} target="_blank" rel="noopener">IRCTC refund (TDR)<Icon name="external" size={15} /></a>
      </>}
    </main>
  );
}
