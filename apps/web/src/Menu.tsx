import { useEffect, useState } from 'react';
import { callText } from './i18n-call';
import { navigate } from './nav';
import { acct } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import { resumePendingLogin } from './Login';
import { openOnboarding } from './Onboarding';
import { openMoveTrips } from './MoveTrips';
import { tripsToMove } from './accountBridge';
import { myTrips } from './api';
import { ApiError, session, signOut, useSession } from './session';
import { ComingSoon } from './ComingSoon';
import { useWaEnabled } from './flags';
import { ConfirmSheet } from './BottomSheet';
import { shellText } from './i18n-shell';
import { alertsText } from './i18n-alerts';
import { setWakePref, wakePref } from './wakeLock';
import { tilesSaved } from './tiles';
import './account.css';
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

/** Settings on the Account tab: keep the screen on while tracking (the same choice as the trip screen), offline save status. */
function Settings({ lang }: { lang: Lang }) {
  const a = alertsText(lang);
  const [wake, setWake] = useState(wakePref);
  const saved = myTrips().filter((x) => (tilesSaved(x.token)?.ok ?? 0) > 0).length;
  return (
    <section className="acct-sec" aria-labelledby="acct-settings">
      <h2 id="acct-settings" className="sec-h">{a.settings}</h2>
      <div className="card acct-list">
        <label className="toggle acct-row"><Icon name="settings" size={20} /><span><b>{a.keepOn}</b><small className="muted">{a.keepOnSub}</small></span>
          <input type="checkbox" role="switch" checked={wake} onChange={(e) => { setWake(e.target.checked); setWakePref(e.target.checked); }} /></label>
        <div className="acct-row"><Icon name="wifiOff" size={20} /><span><b>{a.offlineTitle}</b><small className="muted">{a.offlineSub} {saved ? a.offlineCount(saved) : a.offlineNone}</small></span></div>
      </div>
    </section>
  );
}

/**
 * Account tab (/account): sign in (optional) or continue without, or the signed-in profile (masked mobile and email),
 * WhatsApp setup, move this phone's trips, settings, Privacy, Delete my data, Sign out. While WhatsApp is off
 * (waEnabled false) the WhatsApp parts are replaced by the "Coming soon" card. (Was the header menu before the redesign.)
 */
export function AccountPanel({ lang }: { lang: Lang }) {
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
      <Settings lang={lang} />
      <section className="acct-sec" aria-labelledby="acct-privacy">
        <h2 id="acct-privacy" className="sec-h">{a.privacyData}</h2>
        <div className="tool-row"><Icon name="shield" size={22} /><div className="tool-txt"><b>{t.privacy}</b><span>{a.privacySub}</span></div>
          <button className="secondary" onClick={() => navigate('/privacy')}>{a.open}</button></div>
        <p className="small muted reminders">{callText(lang).reminders}</p>
        {s && <div className="card acct-list">
          <DeleteAccount lang={lang} onDone={setNote} />
          <button className="item" onClick={async () => { await signOut(); setNote(''); }}><Icon name="logout" size={18} />{t.signOut}</button>
        </div>}
      </section>
    </section>
  );
}
