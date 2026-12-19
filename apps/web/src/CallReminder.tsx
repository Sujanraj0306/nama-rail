import { useEffect, useState } from 'react';
import type { ArrivalView } from '@nama/engine';
import { api, type CallReminder as CR } from './api';
import { errText, type Lang } from './i18n';
import { callText } from './i18n-call';
import { useSession } from './session';
import { navigate } from './nav';
import { buzz, loadFired, saveFired } from './arrivalBanner';
import { Icon } from './Icon';

/**
 * "Call me before my station": a switch per trip, off by default. Only a signed-in account can turn it on (the account's
 * number gets the call); not signed in, it goes to sign-in and back to this trip. "Test call now" beside it when on.
 */
export function CallReminderCard({ token, value, lang }: { token: string; value?: CR; lang: Lang }) {
  const t = callText(lang);
  const s = useSession();
  const [local, setLocal] = useState<CR | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const sig = JSON.stringify(value ?? null);
  useEffect(() => { setLocal(null); }, [sig]);
  const cr = local ?? value ?? { on: false, night: false };
  const login = () => navigate(`/login?next=${encodeURIComponent(`/t/${token}`)}`);
  async function set(on: boolean, night: boolean) {
    if (!s) { login(); return; }
    setBusy(true); setMsg('');
    try { setLocal((await api.setCall(token, { on, night, lang })).callReminder); } catch (e: any) { setMsg(errText(e, lang)); } finally { setBusy(false); }
  }
  async function test() {
    setBusy(true); setMsg('');
    try { const r = await api.testCall(token); setLocal(r.callReminder); if (r.ok) setMsg(t.callTestSent); } catch (e: any) { setMsg(errText(e, lang)); } finally { setBusy(false); }
  }
  const err = cr.lastError === 'unverified' ? t.callLimited : cr.lastError === 'cap' ? t.callCap : cr.lastError === 'nophone' ? t.callNoPhone : cr.lastError === 'failed' || cr.lastError === 'service' ? t.callService : '';
  return (
    <div className="card slim call-reminder">
      <label className="toggle"><span><b>{t.callTitle}</b><br /><small className="muted">{s ? t.callSub : t.callSignIn}</small></span>
        <input type="checkbox" data-testid="call-switch" checked={!!s && cr.on} disabled={busy} onChange={(e) => set(e.target.checked, cr.night)} /></label>
      {s && cr.on && <>
        <label className="small"><input type="checkbox" checked={cr.night} disabled={busy} onChange={(e) => set(true, e.target.checked)} /> {t.callNight}</label>
        <button className="secondary" disabled={busy} onClick={test}><Icon name="bell" size={16} />{t.callTest}</button>
      </>}
      {err && <p className="small note" role="status">{err}</p>}
      {msg && <p className="small" role="status">{msg}</p>}
    </div>
  );
}

export const ALARM_MIN = 15;
/** The station to ring for now: at most 15 minutes away, not reached, not rung before on this phone (`<code>:15`). */
export function alarmDue(arrivals: ArrivalView[] | undefined, fired: string[]): ArrivalView | undefined {
  return (arrivals ?? []).filter((a) => Number.isFinite(a.minutesAway) && a.minutesAway >= 1 && a.minutesAway <= ALARM_MIN && !fired.includes(`${a.code}:${ALARM_MIN}`))
    .sort((a, b) => a.minutesAway - b.minutesAway)[0];
}

/**
 * Full-screen "<Station> in 15 minutes" with sound and vibration, for everyone, once per station (kept with the arrival
 * banner's marks on this phone). Works offline: `arrivals` is the server's view or the phone's own estimate.
 */
export function StationAlarm({ token, arrivals, lang }: { token: string; arrivals: ArrivalView[] | undefined; lang: Lang }) {
  const t = callText(lang);
  const [show, setShow] = useState<ArrivalView | null>(null);
  const due = alarmDue(arrivals, loadFired(token));
  useEffect(() => {
    if (!due) return;
    saveFired(token, [...loadFired(token), `${due.code}:${ALARM_MIN}`]);
    setShow(due);
    buzz(); const a = setTimeout(buzz, 1300), b = setTimeout(buzz, 2600);
    try { navigator.vibrate?.([400, 200, 400, 200, 400]); } catch { /* not supported */ }
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [token, due?.code]);
  if (!show) return null;
  return (
    <div className="station-alarm" role="alertdialog" aria-modal="true" aria-labelledby="alarm-h">
      <Icon name="pin" size={48} />
      <h1 id="alarm-h">{t.alarmIn(show.name)}</h1>
      <p>{t.alarmSub}</p>
      <button className="primary wide" onClick={() => setShow(null)}>{t.alarmOk}</button>
    </div>
  );
}
