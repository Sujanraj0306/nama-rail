import { useEffect, useRef, useState } from 'react';
import { forgetAccountTrips, myTrips, rememberTrip } from './api';
import { navigate } from './nav';
import { acct, type AccountDict } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import { ApiError, keepStorage, phoneFromInput, session, useSession, type LoginStart } from './session';
import { openOnboarding } from './Onboarding';
import './account.css';

const POLL_MS = 2_000, WAIT_MS = 3 * 60_000;

/** After sign-in: this device's trips go into the account, the account's trips come onto this device. */
export async function afterSignIn() {
  keepStorage();
  const local = myTrips();
  await session.claimTrips(local.map((x) => x.token)).catch(() => {});
  const known = new Set(local.map((x) => x.token));
  const theirs = await session.accountTrips().catch(() => []);
  // the list shows the last added first: add the latest journey first so the soonest one ends on top
  for (const x of [...theirs].sort((a, b) => b.firstDep - a.firstDep)) if (!known.has(x.token)) rememberTrip(x.token, x.title, { firstDep: x.firstDep, lastArr: x.lastArr, fromAccount: true });
  return session.me().catch(() => null);
}

/**
 * When the session ends (sign out, account deleted, or it expired), the trips copied in from the account leave this
 * phone, so the next person to use it does not see them or hold their links. Call once at start.
 */
export function watchSignOut() {
  void session.ready.then(() => {
    let was = session.isSignedIn();
    session.subscribe(() => { const now = session.isSignedIn(); if (was && !now) void forgetAccountTrips(); was = now; });
  });
}

/** The login being waited for survives a reload or a trip to WhatsApp and back (it expires on the server after 5 minutes). */
type Pending = LoginStart & { started: number };
const PENDING = 'nama:login';
const loadPending = (maxAge = WAIT_MS): Pending | null => {
  try { const p = JSON.parse(localStorage.getItem(PENDING) ?? 'null'); return p && Date.now() - p.started < maxAge ? p : null; } catch { return null; }
};
const savePending = (p: Pending | null) => { try { if (p) localStorage.setItem(PENDING, JSON.stringify(p)); else localStorage.removeItem(PENDING); } catch { /* ignore */ } };

let resuming = false;
/**
 * The phone may restart the app while the user is in WhatsApp (an installed app opens at "/", not "/login").
 * On start and whenever the app comes back to the screen, a login still pending (codes live 5 minutes) is finished here.
 */
export async function resumePendingLogin() {
  const p = loadPending(5 * 60_000);
  if (!p || resuming || location.pathname === '/login') return;
  resuming = true;
  try {
    if ((await session.verifyLogin(p.loginId)) === 'done') {
      savePending(null);
      const me = await afterSignIn();
      if (me && !me.onboarded) openOnboarding();
    }
  } catch (e) { if (e instanceof ApiError) savePending(null); } finally { resuming = false; }
}

function message(e: unknown, t: AccountDict): string {
  if (!(e instanceof ApiError)) return t.offline;
  if (e.status === 410) return t.expired;
  if (e.status === 429) return /10 minutes/.test(e.message) ? t.tooMany : t.locked;
  if (e.status === 400 && /Wrong code/.test(e.message)) return t.wrongCode(Number(/(\d+) tr/.exec(e.message)?.[1] ?? 0));
  if (e.status === 400 && /mobile number/i.test(e.message)) return t.phoneBad;
  return e.status >= 500 ? t.offline : e.message;
}

/** /login: phone number, then one WhatsApp message ("LOGIN 482913") from that number signs the user in. */
export function Login({ lang }: { lang: Lang }) {
  const t = acct(lang);
  const signedIn = useSession();
  const next = new URLSearchParams(location.search).get('next') ?? '/';
  const safeNext = /^\/(?!\/)/.test(next) && !next.startsWith('/login') ? next : '/';
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [login, setLoginState] = useState<Pending | null>(loadPending);
  const [timedOut, setTimedOut] = useState(false);
  const [code, setCode] = useState('');
  const [, tick] = useState(0);
  const polling = useRef(false);
  const done = useRef(false);
  const setLogin = (p: Pending | null) => { savePending(p); setLoginState(p); };

  async function finish() {
    done.current = true;
    setLogin(null);
    const me = await afterSignIn();
    navigate(safeNext);
    if (me && !me.onboarded) setTimeout(openOnboarding, 50);
  }

  async function poll(withCode?: string) {
    if (!login || done.current || (polling.current && !withCode)) return;
    polling.current = true;
    try {
      if ((await session.verifyLogin(login.loginId, withCode)) === 'done') await finish();
    } catch (e) {
      if (e instanceof ApiError && e.status === 400 && withCode) setErr(message(e, t)); // wrong code: keep waiting
      else if (e instanceof ApiError) { setErr(message(e, t)); setLogin(null); }
      // a network error: keep asking
    } finally { polling.current = false; }
  }

  // Ask every 2 s for up to 3 minutes, and at once when the user comes back from WhatsApp.
  useEffect(() => {
    if (!login) return;
    poll();
    const i = setInterval(() => {
      tick((x) => x + 1);
      if (Date.now() - login.started > WAIT_MS) { setTimedOut(true); setLogin(null); }
    }, 1000);
    const p = setInterval(() => poll(), POLL_MS);
    const back = () => { if (document.visibilityState === 'visible') poll(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(i); clearInterval(p); document.removeEventListener('visibilitychange', back); };
  }, [login?.loginId]);

  async function start(e?: React.FormEvent) {
    e?.preventDefault();
    const p = phoneFromInput(phone);
    if (!p) { setErr(t.phoneBad); return; }
    setBusy(true); setErr(''); setTimedOut(false); setCode('');
    try {
      const r = await session.startLogin(p);
      setLogin({ ...r, started: Date.now() });
      window.open(r.waLink, '_blank', 'noopener'); // may be blocked after the wait; the "Open WhatsApp" button is always there
    } catch (x) { setErr(message(x, t)); } finally { setBusy(false); }
  }

  const left = login ? Math.max(0, WAIT_MS - (Date.now() - login.started)) : 0;
  const mmss = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;

  return (
    <main className="account">
      <button className="link" onClick={() => { setLogin(null); navigate(safeNext); }}><Icon name="back" size={16} />{t.notNow}</button>
      <section className="card login">
        <span className="wa-badge"><Icon name="message" size={22} /></span>
        <h1>{login ? t.waitTitle : t.loginTitle}</h1>
        {!login && signedIn && <p className="ok" role="status"><Icon name="check" size={16} /> {t.welcome} · {signedIn.phoneMasked}</p>}
        {!login && <>
          <p className="muted">{t.loginSub}</p>
          <form onSubmit={start} className="stack" noValidate>
            <label htmlFor="phone" className="label">{t.phoneLabel}</label>
            <div className={`phone ${err ? 'bad' : ''}`}>
              <span aria-hidden="true">+91</span>
              <input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210" value={phone}
                aria-invalid={!!err} aria-describedby={err ? 'login-err' : undefined}
                onChange={(e) => { setPhone(e.target.value); setErr(''); }} />
            </div>
            {err && <p className="error" id="login-err" role="alert">{err}</p>}
            {timedOut && !err && <p className="error" role="alert">{t.timeout}</p>}
            <button className="primary wide" disabled={busy || !phone.trim()}>{busy ? '…' : <><Icon name="message" size={17} />{timedOut ? t.tryAgain : t.continueWa}</>}</button>
          </form>
          <p className="small muted">{t.optional}</p>
          <p className="small muted">{t.agree} <a href="/privacy" onClick={(e) => { e.preventDefault(); navigate('/privacy'); }}>{t.privacy}</a></p>
        </>}
        {login && <>
          <ol className="steps">
            <li><span className="n" aria-hidden="true">1</span><div>{t.step1}<code className="wa-text">{login.waText}</code></div></li>
            <li><span className="n" aria-hidden="true">2</span><div>{t.step2}</div></li>
            <li><span className="n" aria-hidden="true">3</span><div>{t.step3}</div></li>
          </ol>
          <a className="btn primary wide" href={login.waLink} target="_blank" rel="noopener"><Icon name="message" size={17} />{t.openWa}</a>
          <p className="waiting" role="status"><span className="pulse" aria-hidden="true" />{t.waiting} · {mmss}</p>
          {login.codeSent && (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); if (/^\d{6}$/.test(code)) poll(code); }}>
              <label htmlFor="code" className="label">{t.codeAsk}</label>
              <div className="row">
                <input id="code" className="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setErr(''); }} />
                <button className="secondary" disabled={code.length !== 6}>{t.verify}</button>
              </div>
            </form>
          )}
          {err && <p className="error" role="alert">{err}</p>}
          <button className="link" onClick={() => { setLogin(null); setErr(''); }}>{t.otherNumber}</button>
        </>}
      </section>
    </main>
  );
}
