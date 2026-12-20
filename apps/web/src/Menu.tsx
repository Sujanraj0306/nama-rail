import { useEffect, useState } from 'react';
import { callText } from './i18n-call';
import { navigate } from './nav';
import { acct } from './i18n-account';
import { dict, type Lang } from './i18n';
import { Icon } from './Icon';
import { resumePendingLogin } from './Login';
import { openOnboarding } from './Onboarding';
import { openMoveTrips } from './MoveTrips';
import { tripsToMove } from './accountBridge';
import { api, myTrips } from './api';
import { deviceId } from './device';
import { ApiError, session, signOut, useSession } from './session';
import { ComingSoon } from './ComingSoon';
import { loadConfig, useWaEnabled } from './flags';
import { ConfirmSheet } from './BottomSheet';
import { shellText } from './i18n-shell';
import { alertsText } from './i18n-alerts';
import { setWakePref, wakePref } from './wakeLock';
import { tilesSaved } from './tiles';
import './account.css';
import { reportText } from './i18n-report';
import './screens-account.css';

/** "Delete my data" with a confirmation bottom sheet (no window.confirm): DELETE /me, then signed out on this phone. */
export function DeleteAccount({ lang, className = 'item danger', onDone }: { lang: Lang; className?: string; onDone?: (msg: string) => void }) {
  const t = acct(lang);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function del() {
    setBusy(true); setErr('');
    try { await session.deleteAccount(); setAsk(false); onDone?.(t.deleted); }
    catch (e) { setErr(e instanceof ApiError ? e.message : t.offline); }
    finally { setBusy(false); }
  }
  return <>
    <button className={className} onClick={() => { setErr(''); setAsk(true); }}><Icon name="trash" size={18} />{t.deleteData}</button>
    <ConfirmSheet open={ask} danger icon="trash" title={t.deleteAsk} text={t.deleteSub} error={err}
      yes={busy ? t.deleting : t.deleteYes} no={t.cancel} busy={busy} onYes={del} onNo={() => setAsk(false)} />
  </>;
}

/**
 * On start: a signed-in phone checks the account still exists (and learns `onboarded`; a dead session is dropped),
 * and a sign-in left waiting while the user was in WhatsApp is finished (also when the app comes back to the screen).
 * Called once by App (it used to live in the header menu).
 */
export function useAccountStart() {
  useEffect(() => {
    session.ready.then(() => { if (session.isSignedIn()) session.me().catch(() => {}); resumePendingLogin(); });
    const back = () => { if (document.visibilityState === 'visible') resumePendingLogin(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
}

/** Notification permission on this phone: status, and a Turn on button (also registers this phone for trip alerts). */
function NotifRow({ lang }: { lang: Lang }) {
  const a = alertsText(lang);
  const has = typeof Notification !== 'undefined';
  const [perm, setPerm] = useState<string>(has ? Notification.permission : 'none');
  const [busy, setBusy] = useState(false);
  async function enable() {
    setBusy(true);
    try {
      const p = await Notification.requestPermission(); setPerm(p);
      if (p !== 'granted' || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
      const { vapidPublic } = await loadConfig();
      if (!vapidPublic) return;
      const reg = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(vapidPublic.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((vapidPublic.length + 3) % 4)), (c) => c.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
      await api.devicePush(deviceId(), sub.toJSON()).then(() => localStorage.setItem('nama:devpush', String(Date.now()))).catch(() => {});
    } catch { /* the status line shows the permission */ } finally { setBusy(false); }
  }
  const sub = perm === 'granted' ? a.notifOn : perm === 'denied' ? a.notifDenied : perm === 'none' ? a.notifNone : a.notifOff;
  return (
    <div className="acct-row"><Icon name="bell" size={20} /><span><b>{a.notifTitle}</b><small className="muted">{sub}</small></span>
      {perm === 'default' && <button className="secondary" disabled={busy} onClick={enable}>{a.enable}</button>}
      {perm === 'granted' && <Icon name="checkCircle" size={20} />}
    </div>
  );
}

/**
 * Settings on the Account tab: a copy of settings that also live in their own places (same storage keys), so they can be
 * changed from here too. Language (the header button), keep the screen on (trip screen), offline maps status, phone
 * notifications, help others on this train ('nama:share', trip screen), the per-trip reminders (Alerts tab), WhatsApp status.
 */
function Settings({ lang, onLang }: { lang: Lang; onLang?: (l: Lang) => void }) {
  const a = alertsText(lang), t = dict(lang);
  const wa = useWaEnabled();
  const [wake, setWake] = useState(wakePref);
  const [share, setShare] = useState(() => localStorage.getItem('nama:share') === '1');
  const saved = myTrips().filter((x) => (tilesSaved(x.token)?.ok ?? 0) > 0).length;
  return <>
    <section className="acct-sec" aria-labelledby="acct-settings">
      <h2 id="acct-settings" className="sec-h">{a.appSec}</h2>
      <div className="card acct-list">
        <div className="acct-row"><Icon name="translate" size={20} /><span><b>{a.language}</b><small className="muted">{a.languageSub}</small></span>
          <div className="acct-lang" role="group" aria-label={a.language}>
            <button className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => onLang?.('en')}>English</button>
            <button className={lang === 'hi' ? 'on' : ''} aria-pressed={lang === 'hi'} onClick={() => onLang?.('hi')} lang="hi">हिन्दी</button>
          </div></div>
        <label className="toggle acct-row"><Icon name="settings" size={20} /><span><b>{a.keepOn}</b><small className="muted">{a.keepOnSub}</small></span>
          <input type="checkbox" role="switch" checked={wake} onChange={(e) => { setWake(e.target.checked); setWakePref(e.target.checked); }} /></label>
        <div className="acct-row"><Icon name="wifiOff" size={20} /><span><b>{a.offlineMaps}</b><small className="muted">{a.offlineSub} {saved ? a.offlineCount(saved) : a.offlineNone}</small></span></div>
      </div>
    </section>
    <section className="acct-sec" aria-labelledby="acct-notif">
      <h2 id="acct-notif" className="sec-h">{a.notifSec}</h2>
      <div className="card acct-list">
        <NotifRow lang={lang} />
        <div className="acct-row"><Icon name="phone" size={20} /><span><b>{a.remindersTitle}</b><small className="muted">{callText(lang).reminders}</small></span>
          <button className="secondary" onClick={() => navigate('/alerts')}>{a.openAlerts}</button></div>
        {wa && <div className="acct-row"><Icon name="whatsapp" size={20} /><span><b>{a.waSec}</b><small className="muted">{a.waTrial}</small></span></div>}
      </div>
    </section>
    <section className="acct-sec" aria-labelledby="acct-train">
      <h2 id="acct-train" className="sec-h">{a.trainSec}</h2>
      <div className="card acct-list">
        <label className="toggle acct-row"><Icon name="users" size={20} /><span><b>{t.help}</b><small className="muted">{t.helpSub}</small></span>
          <input type="checkbox" role="switch" checked={share} onChange={(e) => { setShare(e.target.checked); localStorage.setItem('nama:share', e.target.checked ? '1' : '0'); }} /></label>
      </div>
    </section>
  </>;
}

/**
 * Account tab (/account): sign in (optional) or continue without, or the signed-in profile (masked mobile and email),
 * WhatsApp setup, move this phone's trips, settings, Privacy, Delete my data, Sign out. While WhatsApp is off
 * (waEnabled false) the WhatsApp parts are replaced by the "Coming soon" card. (Was the header menu before the redesign.)
 */
export function AccountPanel({ lang, onLang }: { lang: Lang; onLang?: (l: Lang) => void }) {
  const t = acct(lang);
  const a = alertsText(lang);
  const s0 = shellText(lang);
  const wa = useWaEnabled();
  const s = useSession();
  const [note, setNote] = useState('');
  const [toMove, setToMove] = useState<string[]>([]);

  // signed in: this phone's own trips the account does not have yet can still be moved later ("Not now" or an error)
  useEffect(() => {
    if (!s) { setToMove([]); return; }
    let live = true;
    session.accountTrips().then((theirs) => { if (live) setToMove(tripsToMove(myTrips(), theirs.map((x) => x.token))); }).catch(() => {});
    return () => { live = false; };
  }, [!!s]);

  return (
    <section id="acct-menu" className="acct-panel" role="region" aria-label={s0.account}>
      {note && <p className="ok small card slim" role="status"><Icon name="check" size={15} /> {note}</p>}
      {s ? <>
        <div className="card acct-profile">
          <div className="who"><span className="avatar"><Icon name="account" size={26} /></span>
            <div><small>{t.signedInAs} · {a.mobile}</small><b>{s.phoneMasked}</b>{s.emailMasked && <small className="email">{s.emailMasked}</small>}</div></div>
          {wa ? <button className="item" onClick={() => openOnboarding()}><Icon name="message" size={18} />{t.waSetup}</button> : <ComingSoon lang={lang} id="menu-soon" />}
          {toMove.length > 0 && <button className="item" onClick={() => openMoveTrips(toMove)}><Icon name="ticket" size={18} />{t.moveMenu}</button>}
        </div>
      </> : <>
        <div className="card acct-profile">
          <div className="who"><span className="avatar"><Icon name="account" size={26} /></span><div><b>{a.profile}</b><small>{wa ? t.signInWhy : t.signInWhyNoWa}</small></div></div>
          <button className="primary wide" onClick={() => navigate(`/login?next=${encodeURIComponent('/account')}`)}><Icon name="user" size={17} />{t.signIn}</button>
          <button className="secondary wide" onClick={() => navigate('/')}>{t.continueWithout}</button>
          <p className="small muted">{t.withoutSub}</p>
          {!wa && <ComingSoon lang={lang} id="menu-soon" />}
        </div>
      </>}
      <Settings lang={lang} onLang={onLang} />
      <section className="acct-sec" aria-labelledby="acct-privacy">
        <h2 id="acct-privacy" className="sec-h">{a.privacyData}</h2>
        <div className="tool-row"><Icon name="shield" size={22} /><div className="tool-txt"><b>{t.privacy}</b><span>{a.privacySub}</span></div>
          <button className="secondary" onClick={() => navigate('/privacy')}>{a.open}</button></div>
        {s && <div className="card acct-list">
          <DeleteAccount lang={lang} onDone={setNote} />
          <button className="item" onClick={async () => { await signOut(); setNote(''); }}><Icon name="logout" size={18} />{t.signOut}</button>
        </div>}
      </section>
      {/* last, on purpose (owner): Report a bug at the bottom of Account */}
      <section className="acct-sec" aria-labelledby="acct-help">
        <h2 id="acct-help" className="sec-h">{reportText(lang).helpH}</h2>
        <div className="tool-row"><Icon name="bug" size={22} /><div className="tool-txt"><b>{reportText(lang).rowTitle}</b><span>{reportText(lang).rowSub}</span></div>
          <button className="secondary" onClick={() => navigate('/report')}>{reportText(lang).open}</button></div>
      </section>
    </section>
  );
}
