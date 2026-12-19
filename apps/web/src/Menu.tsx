import { useEffect, useRef, useState } from 'react';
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
import './account.css';

/** "Delete my data" with an in-page confirmation (no window.confirm): DELETE /me, then signed out on this phone. */
export function DeleteAccount({ lang, className = 'item danger', onDone }: { lang: Lang; className?: string; onDone?: (msg: string) => void }) {
  const t = acct(lang);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ask) yes.current?.focus(); }, [ask]);
  if (!ask) return <button className={className} onClick={() => setAsk(true)}><Icon name="trash" size={18} />{t.deleteData}</button>;
  async function del() {
    setBusy(true); setErr('');
    try { await session.deleteAccount(); setAsk(false); onDone?.(t.deleted); }
    catch (e) { setErr(e instanceof ApiError ? e.message : t.offline); }
    finally { setBusy(false); }
  }
  return (
    <div className="confirm" role="group" aria-labelledby="del-ask" aria-describedby="del-sub">
      <b id="del-ask">{t.deleteAsk}</b>
      <p id="del-sub" className="small muted">{t.deleteSub}</p>
      {err && <p className="error" role="alert">{err}</p>}
      <button ref={yes} className="danger-btn wide" disabled={busy} onClick={del}>{busy ? t.deleting : t.deleteYes}</button>
      <button className="secondary wide" disabled={busy} onClick={() => setAsk(false)}>{t.cancel}</button>
    </div>
  );
}

/**
 * Header menu: sign in (optional), or the signed-in phone (masked), WhatsApp setup, Privacy, Delete my data, Sign out.
 * While WhatsApp is off (waEnabled false) the WhatsApp parts are replaced by the "Coming soon" card.
 */
export function AccountMenu({ lang }: { lang: Lang }) {
  const t = acct(lang);
  const wa = useWaEnabled();
  const s = useSession();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [toMove, setToMove] = useState<string[]>([]);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); setNote(''); };
  const go = (to: string) => { close(); navigate(to); };

  // A signed-in phone checks once per start that the account still exists (and learns `onboarded`); a dead session is dropped.
  // On start: a signed-in phone checks the account still exists (and learns `onboarded`; a dead session is dropped),
  // and a sign-in left waiting while the user was in WhatsApp is finished (also when the app comes back to the screen).
  useEffect(() => {
    session.ready.then(() => { if (session.isSignedIn()) session.me().catch(() => {}); resumePendingLogin(); });
    const back = () => { if (document.visibilityState === 'visible') resumePendingLogin(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  // signed in: this phone's own trips the account does not have yet can still be moved later ("Not now" or an error)
  useEffect(() => {
    if (!open || !s) { setToMove([]); return; }
    let live = true;
    session.accountTrips().then((theirs) => { if (live) setToMove(tripsToMove(myTrips(), theirs.map((x) => x.token))); }).catch(() => {});
    return () => { live = false; };
  }, [open, !!s]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('button, a')?.focus();
    const down = (e: PointerEvent) => { const n = e.target as Node; if (!panel.current?.contains(n) && !btn.current?.contains(n)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); btn.current?.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('popstate', close);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); window.removeEventListener('popstate', close); };
  }, [open]);

  return (
    <div className="acct">
      <button ref={btn} className={`menu-btn ${s ? 'in' : ''}`} aria-label={s ? `${t.menu} · ${t.signedInAs}` : t.menu} aria-expanded={open} aria-controls="acct-menu" onClick={() => (open ? close() : setOpen(true))}>
        <Icon name={s ? 'user' : 'menu'} size={20} />{s && <span className="on-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div id="acct-menu" ref={panel} className="menu-panel" role="region" aria-label={t.menu}>
          {note && <p className="ok small" role="status"><Icon name="check" size={15} /> {note}</p>}
          {s ? <>
            <div className="who"><span className="avatar"><Icon name="user" size={18} /></span><div><small>{t.signedInAs}</small><b>{s.phoneMasked}</b>{s.emailMasked && <small className="email">{s.emailMasked}</small>}</div></div>
            {wa ? <button className="item" onClick={() => { close(); openOnboarding(); }}><Icon name="message" size={18} />{t.waSetup}</button> : <ComingSoon lang={lang} id="menu-soon" />}
            {toMove.length > 0 && <button className="item" onClick={() => { close(); openMoveTrips(toMove); }}><Icon name="ticket" size={18} />{t.moveMenu}</button>}
            <button className="item" onClick={() => go('/privacy')}><Icon name="shield" size={18} />{t.privacy}</button>
            <p className="small muted reminders">{callText(lang).reminders}</p>
            <DeleteAccount lang={lang} onDone={setNote} />
            <button className="item" onClick={async () => { await signOut(); setNote(''); btn.current?.focus(); }}><Icon name="logout" size={18} />{t.signOut}</button>
          </> : <>
            <p className="small muted">{wa ? t.signInWhy : t.signInWhyNoWa}</p>
            <button className="primary wide" onClick={() => go(`/login?next=${encodeURIComponent(location.pathname)}`)}><Icon name="user" size={17} />{t.signIn}</button>
            {!wa && <ComingSoon lang={lang} id="menu-soon" />}
            <button className="item" onClick={() => go('/privacy')}><Icon name="shield" size={18} />{t.privacy}</button>
            <p className="small muted reminders">{callText(lang).reminders}</p>
          </>}
        </div>
      )}
    </div>
  );
}
