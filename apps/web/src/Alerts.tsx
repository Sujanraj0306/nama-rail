import { useEffect, useState } from 'react';
import { accountTrips, onAccountChange } from './accountBridge';
import { api, ApiError, myTrips, type TripView } from './api';
import { CallReminderCard } from './CallReminder';
import { deviceId } from './device';
import { loadConfig } from './flags';
import { tripTimes } from './flow';
import { time, type Lang, LEVEL_UI } from './i18n';
import { alertsText } from './i18n-alerts';
import { shellText } from './i18n-shell';
import { Icon } from './Icon';
import { linkTo } from './nav';
import { WhatsAppUpdates } from './WhatsAppUpdates';
import './screens-account.css';

interface Row { token: string; title: string; demo?: boolean; view?: TripView; err?: boolean }
type Alert = TripView['alerts'][number] & { token: string; title: string; demo?: boolean };

/** The trips this user has: saved on this phone plus the account's (signed in), each with its trip view (cached offline). */
function useTripViews(): Row[] | null {
  const [rows, setRows] = useState<Row[] | null>(null);
  async function load() {
    const map = new Map<string, Row>();
    for (const d of myTrips()) map.set(d.token, { token: d.token, title: d.title, demo: d.demo });
    for (const a of await accountTrips()) if (!map.has(a.token)) map.set(a.token, { token: a.token, title: a.title });
    const list = [...map.values()];
    if (!list.length) { setRows([]); return; }
    const done = await Promise.all(list.map(async (x): Promise<Row | null> => {
      try { const r = await api.trip(x.token); return { ...x, demo: x.demo ?? r.view.demo, view: r.view }; }
      catch (e) { return e instanceof ApiError && e.status === 404 ? null : { ...x, err: true }; }
    }));
    setRows(done.filter((x): x is Row => !!x));
  }
  useEffect(() => {
    load();
    const f = () => load();
    addEventListener('nama:ticket-added', f); addEventListener('nama:trip-deleted', f);
    const off = onAccountChange(f);
    return () => { removeEventListener('nama:ticket-added', f); removeEventListener('nama:trip-deleted', f); off(); };
  }, []);
  return rows;
}

/**
 * "Trip alerts" switch: the same push subscription as the trip screen's alerts button (POST /trips/<t>/push and this
 * phone's device subscription). Once on it stays on (the server has no "off" for a subscription).
 */
function PushSwitch({ token, lang }: { token: string; lang: Lang }) {
  const a = alertsText(lang);
  const [on, setOn] = useState(() => localStorage.getItem('nama:push:' + token) === '1');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  async function enable() {
    setBusy(true); setMsg('');
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) { setMsg(a.pushInstall); return; }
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
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <div className={`card slim push-switch ${on ? 'on-card' : ''}`}>
      <label className="toggle"><span><b>{a.pushTitle}</b><br /><small className="muted">{on ? a.pushOn : a.pushOff}</small></span>
        <input type="checkbox" role="switch" aria-label={a.pushTitle} checked={on} disabled={on || busy} onChange={(e) => { if (e.target.checked) void enable(); }} /></label>
      {msg && <p className="small" role="status">{msg}</p>}
    </div>
  );
}

const WEATHER = new Set(['fog', 'rain', 'storm', 'heat', 'snow', 'landslide', 'flood']);
const istDay = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Day heading for a notification: Today, Yesterday, or the date (India time). */
export function dayLabel(t: number, now: number, lang: Lang): string {
  const a = alertsText(lang), d = istDay(t);
  if (d === istDay(now)) return a.today;
  if (d === istDay(now - 86_400_000)) return a.yesterday;
  return new Date(t).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** Notifications newest first, in day groups (a group keeps the newest-first order). */
export function groupByDay<T extends { time: number }>(list: T[], now: number, lang: Lang): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const x of [...list].sort((p, q) => q.time - p.time)) {
    const day = dayLabel(x.time, now, lang);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(x); else out.push({ day, items: [x] });
  }
  return out;
}

function Notice({ x, lang }: { x: Alert; lang: Lang }) {
  const a = alertsText(lang);
  const arrival = x.kind === 'arrival', weather = WEATHER.has(x.kind);
  const ui = arrival ? null : LEVEL_UI[x.to];
  const label = arrival ? a.kindArrival : weather ? a.kindWeather : ui?.[lang];
  const icon = arrival ? 'pin' : weather ? x.kind : null;
  return (
    <li>
      <a className="al-item" {...linkTo(`/t/${x.token}`)} style={ui ? { borderLeftColor: ui.color } : undefined}>
        <span className="al-ic" style={ui ? { background: ui.tint, color: ui.ink } : undefined}>
          {icon ? <Icon name={icon as any} size={17} /> : <span className="dot" style={{ background: ui?.color }} />}
        </span>
        <span className="al-txt">
          <span className="al-top">{label && <b style={ui ? { color: ui.ink } : undefined}>{label}</b>}{x.demo && <span className="chip cream al-sample">{a.sample}</span>}<time>{time(x.time, lang)}</time></span>
          <span className="al-reason">{x.reason}</span>
          <span className="al-trip">{x.title}<Icon name="chevron" size={14} /></span>
        </span>
      </a>
    </li>
  );
}

/**
 * Alerts tab (/alerts), a notification center. Top: the past notifications of all this user's trips (phone + account),
 * newest first, grouped by day; a tap opens the trip. Bottom: alert settings, the switches of each current or upcoming
 * trip (trip alerts on this phone, call before my station, WhatsApp updates). The same switches as on the trip screen.
 */
export function Alerts({ lang }: { lang: Lang }) {
  const a = alertsText(lang), s = shellText(lang);
  const rows = useTripViews();
  const alerts: Alert[] = (rows ?? []).flatMap((r) => (r.view?.alerts ?? []).map((x) => ({ ...x, token: r.token, title: r.title, demo: r.demo })));
  const groups = groupByDay(alerts, Date.now(), lang);
  const active = (rows ?? []).filter((r) => {
    const end = r.view ? tripTimes(r.view).lastArr : 0;
    return !(r.view && end > 0 && r.view.now > end + 3_600_000);
  });
  return (
    <main className="alerts-page">
      <h1 className="page-h">{s.alertsTitle}</h1>
      <p className="muted">{s.alertsSub}</p>
      {rows === null && <p className="card slim muted" role="status">{a.loading}</p>}
      {rows && rows.length === 0 && (
        <section className="card empty-alerts">
          <span className="al-empty-ic"><Icon name="bell" size={24} /></span>
          <p>{a.noTrips}</p>
          <a className="btn primary wide" {...linkTo('/')}><Icon name="search" size={17} />{a.findTrains}</a>
        </section>
      )}
      {rows && rows.length > 0 && <>
        <section className="al-sec" aria-labelledby="al-latest">
          <h2 id="al-latest" className="sec-h">{a.history}</h2>
          <p className="small muted">{a.historySub}</p>
          {groups.length === 0 ? <p className="card slim muted al-empty">{a.noAlerts}</p> : groups.map((g) => (
            <div key={g.day} className="al-day">
              <h3 className="al-day-h">{g.day}</h3>
              <ul className="al-list">{g.items.map((x, i) => <Notice key={`${x.token}-${x.time}-${i}`} x={x} lang={lang} />)}</ul>
            </div>
          ))}
        </section>
        <section className="al-sec" aria-labelledby="al-trips">
          <h2 id="al-trips" className="sec-h">{a.alertSettings}</h2>
          <p className="small muted al-per-trip"><Icon name="info" size={15} /> {a.setPerTrip}</p>
          {active.length === 0 && <p className="card slim muted">{a.noActive}</p>}
          {active.map((r) => (
            <article key={r.token} className="card al-trip-card" aria-label={r.title}>
              <header className="al-trip-h">
                <Icon name="trainFront" size={20} />
                <b>{r.title}</b>
                {r.demo && <span className="chip cream al-sample">{a.sample}</span>}
                <a className="link al-open" {...linkTo(`/t/${r.token}`)}>{a.openTrip}<Icon name="chevron" size={16} /></a>
              </header>
              {r.err && <p className="small muted">{a.loadFailed}</p>}
              {r.view && <div className="al-switches">
                <PushSwitch token={r.token} lang={lang} />
                <CallReminderCard token={r.token} value={r.view.callReminder} lang={lang} />
                <WhatsAppUpdates token={r.token} lang={lang} />
              </div>}
            </article>
          ))}
        </section>
      </>}
    </main>
  );
}
