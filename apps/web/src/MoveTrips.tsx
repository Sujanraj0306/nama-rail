import { useEffect, useRef, useState } from 'react';
import { myTrips, rememberTrip } from './api';
import { acct } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import { session } from './session';
import './account.css';

/** Asks after sign-in whether this phone's own trips go into the account (afterSignIn in Login.tsx). Never automatic. */
export const openMoveTrips = (tokens: string[]) => window.dispatchEvent(new CustomEvent('nama:move-trips', { detail: { tokens } }));

/**
 * "Move the trips on this phone into your account?" Move / Not now. Move links them (POST /me/claim; the account keeps its
 * own trips too, so both lists merge) and marks them as the account's: like the account's other trips, they leave this
 * phone again on sign-out. Not now changes nothing; the next sign-in asks again.
 */
export function MoveTrips({ lang }: { lang: Lang }) {
  const t = acct(lang);
  const [tokens, setTokens] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const ref = useRef<HTMLDialogElement>(null);
  const yes = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const show = (e: Event) => { const list = (e as CustomEvent<{ tokens: string[] }>).detail?.tokens ?? []; if (list.length) { setMsg(''); setTokens(list); } };
    window.addEventListener('nama:move-trips', show);
    return () => window.removeEventListener('nama:move-trips', show);
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (tokens && d && !d.open) { try { d.showModal(); } catch { d.setAttribute('open', ''); } yes.current?.focus(); }
  }, [tokens]);

  const close = () => { ref.current?.close(); setTokens(null); };
  async function move() {
    if (!tokens) return;
    setBusy(true); setMsg('');
    try {
      const r = await session.claimTrips(tokens);
      const mine = new Map(myTrips().map((x) => [x.token, x]));
      for (const tok of tokens) { const x = mine.get(tok); if (x) rememberTrip(tok, x.title, { fromAccount: true }); }
      setMsg(t.moved(r.claimed));
      setTimeout(close, 1200);
    } catch { setMsg(t.moveFailed); } finally { setBusy(false); }
  }

  if (!tokens) return null;
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="mv-title" aria-describedby="mv-sub" aria-modal="true"
      onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="sheet-in">
        <button className="sheet-x" aria-label={t.close} onClick={close}><Icon name="x" size={18} /></button>
        <span className="wa-badge big blue"><Icon name="ticket" size={26} /></span>
        <h2 id="mv-title">{t.moveTitle}</h2>
        <p id="mv-sub" className="muted">{t.moveSub(tokens.length)}</p>
        {msg && <p className="small" role="status">{msg}</p>}
        <button ref={yes} className="primary wide" disabled={busy} onClick={move}>{busy ? '…' : t.moveYes}</button>
        <button className="secondary wide" disabled={busy} onClick={close}>{t.moveNo}</button>
      </div>
    </dialog>
  );
}
