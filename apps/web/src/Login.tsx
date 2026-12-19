import { useEffect, useRef, useState } from 'react';
import { forgetAccountTrips, myTrips, rememberTrip } from './api';
import { navigate } from './nav';
import { acct, type AccountDict } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import { ApiError, emailFromInput, keepStorage, phoneFromInput, session, useSession, type LoginStart } from './session';
import { openOnboarding } from './Onboarding';
import { openMoveTrips } from './MoveTrips';
import { ComingSoon } from './ComingSoon';
import { tripsToMove } from './accountBridge';
import { useWaEnabled, waEnabledNow } from './flags';
import './account.css';

const POLL_MS = 2_000, WAIT_MS = 3 * 60_000, EMAIL_WAIT_MS = 10 * 60_000;

/**
 * After sign-in: the account's trips come onto this phone (they leave again on sign-out). Trips made on this phone
 * before signing in are not moved by themselves: the user is asked (MoveTrips.tsx), and the account keeps its own too.
 */
export async function afterSignIn() {
  keepStorage();
  const local = myTrips();
  const known = new Set(local.map((x) => x.token));
  const theirs = await session.accountTrips().catch(() => []);
  // the list shows the last added first: add the latest journey first so the soonest one ends on top
  for (const x of [...theirs].sort((a, b) => b.firstDep - a.firstDep)) if (!known.has(x.token)) rememberTrip(x.token, x.title, { firstDep: x.firstDep, lastArr: x.lastArr, fromAccount: true });
  const mine = tripsToMove(local, theirs.map((x) => x.token));
  if (mine.length) openMoveTrips(mine);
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

/** WhatsApp pop-up after the first sign-in: only while WhatsApp is on (otherwise the Coming soon card says it). */
const maybeOnboard = (me: { onboarded: boolean } | null) => { if (me && !me.onboarded && waEnabledNow()) openOnboarding(); };

/**
 * The login being waited for survives a reload or a trip to WhatsApp (or the mail app) and back. A WhatsApp login expires
 * on the server after 5 minutes, an emailed code after 10.
 */
type Pending = LoginStart & { started: number };
const PENDING = 'nama:login';
const maxAge = (p: Pending) => (p.via === 'email' ? EMAIL_WAIT_MS : WAIT_MS);
const loadPending = (): Pending | null => {
  try { const p = JSON.parse(localStorage.getItem(PENDING) ?? 'null'); return p && Date.now() - p.started < maxAge(p) ? p : null; } catch { return null; }
};
const savePending = (p: Pending | null) => { try { if (p) localStorage.setItem(PENDING, JSON.stringify(p)); else localStorage.removeItem(PENDING); } catch { /* ignore */ } };

let resuming = false;
/**
 * The phone may restart the app while the user is in WhatsApp (an installed app opens at "/", not "/login").
 * On start and whenever the app comes back to the screen, a WhatsApp login still pending (codes live 5 minutes) is
 * finished here. An emailed code needs the user to type it: that waits on /login.
 */
export async function resumePendingLogin() {
  const p = loadPending();
  if (!p || p.via === 'email' || Date.now() - p.started > 5 * 60_000 || resuming || location.pathname === '/login') return;
  resuming = true;
  try {
    if ((await session.verifyLogin(p.loginId)) === 'done') {
      savePending(null);
      maybeOnboard(await afterSignIn());
    }
  } catch (e) { if (e instanceof ApiError) savePending(null); } finally { resuming = false; }
}

/** The server's message in the app's language (codes from the server where the wording depends on it). */
function message(e: unknown, t: AccountDict): string {
  if (!(e instanceof ApiError)) return t.offline;
  const byCode: Record<string, string> = { 'email-bad': t.emailBad, 'email-mismatch': t.emailMismatch, 'email-cap': t.emailCap, 'email-limit': t.emailLimit, 'email-delivery': t.emailDelivery, 'codes-day': t.codesDay, 'codes-10min': t.tooMany };
  if (e.code && byCode[e.code]) return byCode[e.code];
  if (e.status === 410) return t.expired;
  if (e.status === 429) return /10 minutes/.test(e.message) ? t.tooMany : t.locked;
  if (e.status === 400 && /Wrong code/.test(e.message)) return t.wrongCode(Number(/(\d+) tr/.exec(e.message)?.[1] ?? 0));
  if (e.status === 400 && /mobile number/i.test(e.message)) return t.phoneBad;
  return e.status >= 500 && e.status !== 502 ? t.offline : e.message;
}

/**
 * /login: mobile number + email, then the 6-digit code from the email. While WhatsApp is on (GET /api/config waEnabled)
 * "Continue with WhatsApp" is offered too: one message ("LOGIN 482913") from that number signs the user in.
 * "Continue without signing in" goes back with every feature: trips stay on this phone.
 */
export function Login({ lang }: { lang: Lang }) {
  const t = acct(lang);
  const wa = useWaEnabled();
  const signedIn = useSession();
  const next = new URLSearchParams(location.search).get('next') ?? '/';
  const safeNext = /^\/(?!\/)/.test(next) && !next.startsWith('/login') ? next : '/';
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [err, setErr] = useState('');
  const [errField, setErrField] = useState<'phone' | 'email' | ''>('');
  const [busy, setBusy] = useState(false);
  const [login, setLoginState] = useState<Pending | null>(loadPending);
  const [timedOut, setTimedOut] = useState(false);
  const [code, setCode] = useState('');
  const [, tick] = useState(0);
  const polling = useRef(false);
  const done = useRef(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const setLogin = (p: Pending | null) => { savePending(p); setLoginState(p); };
  const byEmail = login?.via === 'email';

  async function finish() {
    done.current = true;
    setLogin(null);
    const me = await afterSignIn();
    navigate(safeNext);
    if (me && !me.onboarded && waEnabledNow()) setTimeout(openOnboarding, 50);
  }

  async function poll(withCode?: string) {
    if (!login || done.current || (polling.current && !withCode)) return;
    polling.current = true;
    try {
      if ((await session.verifyLogin(login.loginId, withCode)) === 'done') await finish();
    } catch (e) {
      if (e instanceof ApiError && e.status === 400 && withCode) { setErr(message(e, t)); setCode(''); codeRef.current?.focus(); } // wrong code: keep waiting
      else if (e instanceof ApiError) { setErr(message(e, t)); setLogin(null); }
      else if (withCode) setErr(t.offline);
      // a network error while polling: keep asking
    } finally { polling.current = false; }
  }

  // WhatsApp: ask every 2 s for up to 3 minutes, and at once when the user comes back from WhatsApp. Email: the code
  // screen counts down 10 minutes; nothing to poll (the user types the code).
  useEffect(() => {
    if (!login) return;
    if (login.via === 'email') { setTimeout(() => codeRef.current?.focus(), 30); }
    else poll();
    const i = setInterval(() => {
      tick((x) => x + 1);
      if (Date.now() - login.started > maxAge(login)) { setTimedOut(true); setLogin(null); }
    }, 1000);
    if (login.via === 'email') return () => clearInterval(i);
    const p = setInterval(() => poll(), POLL_MS);
    const back = () => { if (document.visibilityState === 'visible') poll(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(i); clearInterval(p); document.removeEventListener('visibilitychange', back); };
  }, [login?.loginId]);

  const bad = (field: 'phone' | 'email', text: string) => { setErr(text); setErrField(field); };
  const clearErr = () => { setErr(''); setErrField(''); };

  async function startEmail(e?: React.FormEvent) {
    e?.preventDefault();
    const p = phoneFromInput(phone);
    if (!p) return bad('phone', t.phoneBad);
    const m = emailFromInput(email);
    if (!m) return bad('email', t.emailBad);
    setBusy(true); clearErr(); setTimedOut(false); setCode('');
    try {
      const r = await session.startEmailLogin(p, m);
      setLogin({ ...r, via: 'email', started: Date.now() });
    } catch (x) { setErr(message(x, t)); setErrField(x instanceof ApiError && x.code === 'email-bad' ? 'email' : ''); } finally { setBusy(false); }
  }

  async function startWa() {
    const p = phoneFromInput(phone);
    if (!p) return bad('phone', t.phoneBad);
    setBusy(true); clearErr(); setTimedOut(false); setCode('');
    try {
      const r = await session.startLogin(p);
      setLogin({ ...r, started: Date.now() });
      if (r.waLink) window.open(r.waLink, '_blank', 'noopener'); // may be blocked after the wait; the "Open WhatsApp" button is always there
    } catch (x) { setErr(message(x, t)); } finally { setBusy(false); }
  }

  const without = () => { setLogin(null); navigate(safeNext); };
  const left = login ? Math.max(0, maxAge(login) - (Date.now() - login.started)) : 0;
  const mmss = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
  const codeForm = (label: string) => (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (/^\d{6}$/.test(code)) poll(code); }}>
      <label htmlFor="code" className="label">{label}</label>
      <div className="row">
        <input id="code" ref={codeRef} className="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••" value={code}
          aria-invalid={!!err} aria-describedby={err ? 'login-err' : undefined}
          onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setErr(''); }} />
        <button className={byEmail ? 'primary' : 'secondary'} disabled={code.length !== 6}>{t.verify}</button>
      </div>
    </form>
  );

  return (
    <main className="account">
      <button className="link" onClick={without}><Icon name="back" size={16} />{t.notNow}</button>
      <section className="card login">
        <span className={`wa-badge ${login && !byEmail ? '' : 'blue'}`}><Icon name={login && !byEmail ? 'message' : login ? 'lock' : 'user'} size={22} /></span>
        <h1>{!login ? t.loginTitleEmail : byEmail ? t.codeTitle : t.waitTitle}</h1>
        {!login && signedIn && <p className="ok" role="status"><Icon name="check" size={16} /> {t.welcome} · {signedIn.phoneMasked}</p>}
        {!login && <>
          <p className="muted">{t.loginSubEmail}</p>
          <form onSubmit={startEmail} className="stack" noValidate>
            <label htmlFor="phone" className="label">{t.phoneLabel}</label>
            <div className={`phone ${errField === 'phone' ? 'bad' : ''}`}>
              <span aria-hidden="true">+91</span>
              <input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210" value={phone}
                aria-invalid={errField === 'phone'} aria-describedby={errField === 'phone' ? 'login-err' : undefined}
                onChange={(e) => { setPhone(e.target.value); clearErr(); }} />
            </div>
            <label htmlFor="email" className="label">{t.emailLabel}</label>
            <input id="email" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="name@gmail.com" value={email}
              className={`email-in ${errField === 'email' ? 'bad' : ''}`} aria-invalid={errField === 'email'} aria-describedby={errField === 'email' ? 'login-err email-hint' : 'email-hint'}
              onChange={(e) => { setEmail(e.target.value); clearErr(); }} />
            <p id="email-hint" className="small muted field-hint">{t.emailHint}</p>
            {err && <p className="error" id="login-err" role="alert">{err}</p>}
            {timedOut && !err && <p className="error" role="alert">{byEmail ? t.expired : t.timeout}</p>}
            <button className="primary wide" disabled={busy || !phone.trim() || !email.trim()}>{busy ? '…' : <><Icon name="lock" size={17} />{timedOut ? t.tryAgain : t.sendCode}</>}</button>
          </form>
          {wa && <button className="secondary wide" disabled={busy || !phone.trim()} onClick={startWa}><Icon name="message" size={17} />{t.continueWa}</button>}
          <p className="or" aria-hidden="true">{lang === 'hi' ? 'या' : 'or'}</p>
          <button className="secondary wide" onClick={without}><Icon name="arrow" size={17} />{t.continueWithout}</button>
          <p className="small muted">{t.withoutSub}</p>
          {!wa && <ComingSoon lang={lang} id="login-soon" />}
          <p className="small muted">{t.agree} <a href="/privacy" onClick={(e) => { e.preventDefault(); navigate('/privacy'); }}>{t.privacy}</a></p>
        </>}
        {login && byEmail && <>
          <p className="muted" role="status">{t.codeSentTo(login.emailMasked ?? '')}</p>
          {codeForm(t.codeLabelEmail)}
          {err && <p className="error" id="login-err" role="alert">{err}</p>}
          <p className="small muted">{t.expiresIn} {mmss}</p>
          {email && phone && <button className="link" disabled={busy} onClick={() => startEmail()}>{t.resend}</button>}
          <button className="link" onClick={() => { setLogin(null); clearErr(); }}>{t.otherEmail}</button>
          <button className="link" onClick={without}>{t.continueWithout}</button>
        </>}
        {login && !byEmail && <>
          <ol className="steps">
            <li><span className="n" aria-hidden="true">1</span><div>{t.step1}<code className="wa-text">{login.waText}</code></div></li>
            <li><span className="n" aria-hidden="true">2</span><div>{t.step2}</div></li>
            <li><span className="n" aria-hidden="true">3</span><div>{t.step3}</div></li>
          </ol>
          <a className="btn primary wide" href={login.waLink} target="_blank" rel="noopener"><Icon name="message" size={17} />{t.openWa}</a>
          <p className="waiting" role="status"><span className="pulse" aria-hidden="true" />{t.waiting} · {mmss}</p>
          {login.codeSent && codeForm(t.codeAsk)}
          {err && <p className="error" role="alert">{err}</p>}
          <button className="link" onClick={() => { setLogin(null); clearErr(); }}>{t.otherNumber}</button>
        </>}
      </section>
    </main>
  );
}
