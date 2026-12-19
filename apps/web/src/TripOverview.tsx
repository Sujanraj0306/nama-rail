/**
 * Trip screen, Overview tab (Figma "1-trip-overview"): the status and arrival card, Plan B, train cards, next station,
 * travel options, weather, the alert / call / WhatsApp switches, share and calendar, help others, review, delete.
 * Logic is the same as before the redesign (moved here from Live.tsx); only the layout changed.
 */
import { useEffect, useState } from 'react';
import { arrivalText, type ConnectionResult, type Level } from '@nama/engine';
import { api, LegView, TripView } from './api';
import { countdown, COUNTDOWN_TICK_MS, impossibleChange, pretty, riskLine, tripTimes } from './flow';
import { dayTime, Dict, Lang, LEVEL_UI, mins, time } from './i18n';
import { tripScreenText } from './i18n-tripscreen';
import { Icon } from './Icon';
import { navigate } from './nav';
import { RefundButton } from './TripCards';
import { showRefund } from './trip';
import { deviceId } from './device';
import { loadConfig, useWaEnabled } from './flags';
import { waLink } from './contact';

const M = 60_000;
export const lv = (l: Level) => ({ '--lv': LEVEL_UI[l].color, '--lv-tint': LEVEL_UI[l].tint, '--lv-ink': LEVEL_UI[l].ink }) as any;

/** Right side of the status card: expected arrival at the last station and "Get off at …". */
function ArrivalSide({ leg, delayMin, lang }: { leg?: LegView; delayMin?: number; lang: Lang }) {
  if (!leg) return null;
  const x = tripScreenText(lang);
  return (
    <div className="sc-arr">
      <b>{time(leg.schedArr + (delayMin ?? 0) * M, lang)}</b>
      <span>{x.getOffAt(pretty(leg.toName, leg.to))}</span>
    </div>
  );
}

/** One train, no change: the delay as the headline (offline: the phone's estimate, labelled so), arrival on the right. */
export function HeadDelay({ delayMin, estimate, name, level, last, lastDelay, t, lang }: { delayMin?: number; estimate: boolean; name?: string; level: Level; last?: LegView; lastDelay?: number; t: Dict; lang: Lang }) {
  return (
    <section className="level status-card" style={lv(level)}>
      <div className="sc-row">
        <div className="sc-main">
          <h1><span className="sc-dot" aria-hidden="true" />{delayMin && delayMin > 0 ? mins(delayMin, lang) + (lang === 'hi' ? ' देर' : ' late') : LEVEL_UI.green[lang]}</h1>
          <p>{name}{estimate ? ` · ${t.posEstimate}` : ''}</p>
        </div>
        <ArrivalSide leg={last} delayMin={lastDelay} lang={lang} />
      </div>
    </section>
  );
}

/** After the last train is in: "Arrived at Erode · 4:41 pm" (the time from the timetable and the last delay seen). */
export function ArrivedCard({ last, delayMin, lang }: { last: LegView; delayMin?: number; lang: Lang }) {
  const x = tripScreenText(lang);
  return (
    <section className="level status-card arrived" style={lv('green')}>
      <div className="sc-row">
        <div className="sc-main">
          <h1><span className="sc-dot" aria-hidden="true" /><Icon name="checkCircle" size={22} />{x.arrivedAt(pretty(last.toName, last.to), time(last.schedArr + (delayMin ?? 0) * M, lang))}</h1>
          <p>{pretty(last.trainName, last.trainNo)}{last.delayMin === undefined ? ` · ${x.arrivedEst}` : ''}</p>
        </div>
      </div>
    </section>
  );
}

/** Before the trip: countdown to the first train and whether live checks have started (with a button to start them now). */
export function TripStatus({ view, now, t, lang, family, onTrack }: { view: TripView; now: number; t: Dict; lang: Lang; family?: boolean; onTrack: () => Promise<void> }) {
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
export function RiskLines({ conns, legs, token, t, lang, family, last, lastDelay }: { conns: ConnectionResult[]; legs: LegView[]; token: string; t: Dict; lang: Lang; family?: boolean; last?: LegView; lastDelay?: number }) {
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
          <section key={i} className={`level risk status-card ${c.dependsOnPlanB ? 'planb-dep' : ''}`} style={lv(c.level)} aria-label={line.text}>
            <small>{line.head.toUpperCase()}</small>
            <div className="sc-row">
              <div className="sc-main"><h1>{line.level}</h1></div>
              {i === 0 && <ArrivalSide leg={last} delayMin={lastDelay} lang={lang} />}
            </div>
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

/** "Your station is coming" in 20 to 90 min (the banner covers the last 20). */
export function ArriveCard({ next, t, lang }: { next: { name: string; minutesAway: number; final: boolean }; t: Dict; lang: Lang }) {
  return <p className="card slim arrive"><Icon name="pin" size={18} /><span><small className="over">{t.gettingDown}</small><br />{arrivalText({ name: next.name, minutes: next.minutesAway, final: next.final }, lang)}</span></p>;
}

/**
 * Alerts on this phone, no account needed: the subscription is saved for this trip and for the phone (device id), so
 * every trip made on this phone later alerts here too. A phone that already allowed notifications re-sends its
 * subscription twice a day at most (subscriptions change, and rows expire after 30 days).
 * Shown as the green "Trip alerts" switch card; once on it stays on (managed in the Alerts tab).
 */
export function PushButton({ token, t, lang }: { token: string; t: Dict; lang: Lang }) {
  const x = tripScreenText(lang);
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
  return (
    <div id="trip-alerts" className={`card slim switch-card ${on ? 'on-card' : ''}`}>
      <label className="toggle">
        <span><small className="sw-over"><Icon name="bell" size={14} />{x.tripAlerts}</small><b>{on ? t.alertsOn : x.alertsOff}</b><small className="sw-sub">{on ? x.alertsOnSub : x.alertsOffSub}</small></span>
        <input type="checkbox" role="switch" checked={on} aria-label={x.tripAlerts} onChange={() => { if (!on) enable(); }} />
      </label>
      {msg && <p className="small note">{msg}</p>}
    </div>
  );
}

/** Follow the trip on WhatsApp: hidden while WhatsApp is off (waEnabled false). */
export function WhatsAppButton({ code, t }: { code: string; t: Dict }) {
  const wa = useWaEnabled();
  const [num, setNum] = useState('');
  useEffect(() => { loadConfig().then((c) => setNum(c.whatsapp)).catch(() => {}); }, []);
  if (!num || !wa) return null;
  return <a className="btn tile wa" href={waLink(num, code)} target="_blank" rel="noopener noreferrer"><span className="ib"><Icon name="message" /></span>{t.whatsapp}</a>;
}

export function Review({ view, t }: { view: TripView; t: Dict }) {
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
    <section className="card review-card"><h3>{t.review}</h3><span className="muted small">{l.trainName}</span>
      <div className="tags">{TAGS.map((x) => <button key={x} className={tags.includes(x) ? 'tag on' : 'tag'} aria-pressed={tags.includes(x)} onClick={() => setTags(tags.includes(x) ? tags.filter((y) => y !== x) : [...tags, x])}>{t.reviewTags[x] ?? x}</button>)}</div>
      <div className="stars">{[1, 2, 3, 4, 5].map((s) => <button key={s} aria-label={`${s} of 5`} onClick={() => rate(s)}><Icon name="star" size={28} fill /></button>)}</div>
    </section>
  );
}

export function downloadIcs(v: TripView) {
  const f = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ev = v.legs.map((l) => `BEGIN:VEVENT\nUID:${v.token}-${l.id}@namarail\nDTSTAMP:${f(Date.now())}\nDTSTART:${f(l.schedDep)}\nDTEND:${f(l.schedArr)}\nSUMMARY:${l.trainName ?? l.trainNo}: ${l.fromName ?? l.from} → ${l.toName ?? l.to}\nDESCRIPTION:Live status: ${location.origin}/t/${v.token}\nEND:VEVENT`).join('\n');
  const blob = new Blob([`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Nama Rail//EN\n${ev}\nEND:VCALENDAR`], { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'nama-rail-trip.ics'; a.click();
}

/** Share the family's read-only link (system share sheet, else copied). */
export async function shareFamily(url: string, onCopied: () => void) {
  try { await (navigator.share ? navigator.share({ title: 'Nama Rail', url }) : navigator.clipboard.writeText(url)); onCopied(); } catch {}
}
