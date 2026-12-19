import { useEffect, useRef, useState } from 'react';
import { type TicketAdded } from './api';
import { loadConfig, waEnabledNow } from './flags';
import { downloadVcf, waLink } from './contact';
import { acct } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import { session, useSession } from './session';
import './account.css';

/** Opens the "Save Nama Rail on WhatsApp" pop-up (after the first sign-in, and from the menu). */
export const openOnboarding = () => window.dispatchEvent(new Event('nama:onboard'));

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SOON_SEEN = 'nama:wa-soon';

/**
 * While WhatsApp is off (GET /api/config waEnabled false) the pop-up is the "Coming soon" card instead, once, after the
 * first trip of the user's own is added (signed in or not; the demo does not count), and remembered on the phone when
 * closed. The WhatsApp version below is never opened then.
 *
 * Pop-up after the first sign-in, from the menu ("WhatsApp setup"), and after the first ticket is added
 * (window event 'nama:ticket-added') while signed in and not yet onboarded. Any way of closing it marks the user onboarded.
 * A modal <dialog>: the page behind is inert, Tab stays inside, Escape and the backdrop close it.
 */
export function Onboarding({ lang }: { lang: Lang }) {
  const t = acct(lang);
  const s = useSession();
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState<string | null>(null); // null while loading, '' when the server has no WhatsApp number
  const [optIn, setOptIn] = useState(false);
  const [acted, setActed] = useState(false);
  const [soon, setSoon] = useState(false); // the "Coming soon" card (WhatsApp off)
  const ref = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = () => { if (waEnabledNow()) { setSoon(false); setOpen(true); } };
    const ticket = async (e: Event) => {
      if ((e as CustomEvent<TicketAdded>).detail?.demo) return; // the demo is not the user's own trip
      if (!waEnabledNow()) {
        let seen = true; try { seen = localStorage.getItem(SOON_SEEN) === '1'; } catch { /* ignore */ }
        if (!seen) { setSoon(true); setOpen(true); }
        return;
      }
      if (!session.isSignedIn()) return;
      const onboarded = session.current()?.onboarded ?? (await session.me().catch(() => null))?.onboarded ?? true;
      if (!onboarded) setOpen(true);
    };
    window.addEventListener('nama:onboard', show);
    window.addEventListener('nama:ticket-added', ticket);
    return () => { window.removeEventListener('nama:onboard', show); window.removeEventListener('nama:ticket-added', ticket); };
  }, []);

  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement as HTMLElement | null;
    setActed(false);
    setOptIn(!!session.current()?.waOptIn);
    if (!soon) loadConfig().then((c) => setNum(c.whatsapp ?? '')).catch(() => setNum(''));
    const d = ref.current;
    if (d && !d.open) { try { d.showModal(); } catch { d.setAttribute('open', ''); } } // showModal focuses the close button
  }, [open]);

  function close() {
    ref.current?.close();
    setOpen(false);
    if (soon) { try { localStorage.setItem(SOON_SEEN, '1'); } catch { /* ignore */ } }
    else if (session.isSignedIn() && !session.current()?.onboarded) session.setPrefs({ onboarded: true }).catch(() => {});
    back.current?.focus?.();
  }

  function trap(e: React.KeyboardEvent) {
    if (e.key !== 'Tab' || !ref.current) return;
    const f = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  async function toggle(v: boolean) {
    setOptIn(v); setActed(true);
    try { await session.setPrefs({ waOptIn: v }); } catch { setOptIn(!v); }
  }

  if (!open) return null;
  if (soon) return (
    <dialog ref={ref} className="sheet" aria-labelledby="soon-title" aria-describedby="soon-line" aria-modal="true" onKeyDown={trap}
      onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="sheet-in">
        <button className="sheet-x" aria-label={t.close} onClick={close}><Icon name="x" size={18} /></button>
        <span className="wa-badge big"><Icon name="whatsapp" size={26} /></span>
        <h2 id="soon-title">{t.soonTitle} <span className="soon-pill">{t.soonBadge}</span></h2>
        <p id="soon-line" className="muted">{t.soonText}</p>
        <button className="primary wide" onClick={close}>{t.soonOk}</button>
      </div>
    </dialog>
  );
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="ob-title" aria-describedby="ob-line" aria-modal="true" onKeyDown={trap}
      onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="sheet-in">
        <button className="sheet-x" aria-label={t.close} onClick={close}><Icon name="x" size={18} /></button>
        <span className="wa-badge big"><Icon name="message" size={26} /></span>
        <h2 id="ob-title">{t.obTitle}</h2>
        <p id="ob-line" className="muted">{t.obLine}</p>
        {num === null && <div className="skeleton thin" />}
        {num === '' && <p className="small muted">{t.noWa}</p>}
        {num && (
          <div className="ob-actions">
            {/* The wa.me link opens the chat even where WhatsApp's contact search cannot find a business test number. */}
            <a className="btn primary wide" href={waLink(num, 'Hi')} target="_blank" rel="noopener" onClick={() => setActed(true)}><Icon name="message" size={17} />{t.sayHi}</a>
            <button className="link wide" onClick={() => { downloadVcf(num, location.origin); setActed(true); }}><Icon name="download" size={15} />{t.saveContact}</button>
            <p className="small muted">{t.waTip}</p>
          </div>
        )}
        {s && (
          <label className="toggle card slim">
            <span><b>{t.waOptIn}</b><br /><small className="muted">{t.waOptInSub}</small></span>
            <input type="checkbox" checked={optIn} onChange={(e) => toggle(e.target.checked)} />
          </label>
        )}
        <button className="link skip" onClick={close}>{acted ? t.done : t.skip}</button>
      </div>
    </dialog>
  );
}
