import { useEffect, useState } from 'react';
import { dict, Lang } from './i18n';
import { Home } from './Home';
import { Live } from './Live';
import { MyTrips } from './MyTrips';
import { linkTo, navigate, usePath } from './nav';
import { Recovery } from './Recovery';
// account: sign-in (optional), Account tab, WhatsApp pop-up, privacy page
import { Login } from './Login';
import { AccountPanel, useAccountStart } from './Menu';
import { Onboarding } from './Onboarding';
import { MoveTrips } from './MoveTrips';
import { Privacy } from './Privacy';
import { Alerts } from './Alerts';
import { acct } from './i18n-account';
import { Header, MainTab, TabBar } from './Header';
import { shellText } from './i18n-shell';
import { myTrips } from './api';
import { useSession } from './session';
import { CrashGuard, ErrorToast, ReportBug } from './ReportBug';
import { watchErrors } from './report';

let onAppError = () => {};
watchErrors(() => onAppError()); // uncaught errors from our own code: a toast that leads to Report a bug

export { navigate };
function useLang(): [Lang, (l: Lang) => void] { const [l, setL] = useState<Lang>((localStorage.getItem('nama:lang') as Lang) ?? 'en'); return [l, (x) => { localStorage.setItem('nama:lang', x); setL(x); }]; }

/**
 * Routing and the app shell (header band, bottom tab bar). Tabs: Home (/), My trips (/trips), Alerts (/alerts),
 * Account (/account). Also: Live (/t/…), Recovery (/t/…/recovery), family view (/f/…), sign-in (/login), privacy (/privacy).
 */
export default function App() {
  const path = usePath();
  const [lang, setLang] = useLang();
  const t = dict(lang);
  const s = shellText(lang);
  const signedIn = !!useSession();
  useAccountStart();
  const [errShown, setErrShown] = useState(false);
  useEffect(() => { onAppError = () => setErrShown(true); return () => { onAppError = () => {}; }; }, []);
  const m = path.match(/^\/(t|f)\/([A-Za-z0-9]+)(\/recovery)?/);
  const page = m ? '' : ['/trips', '/login', '/privacy', '/alerts', '/account', '/report'].includes(path) ? path : '/';
  const tab: MainTab | null = page === '/' ? 'home' : page === '/trips' || m?.[1] === 't' ? 'trips' : page === '/alerts' ? 'alerts'
    : page === '/account' || page === '/login' || page === '/privacy' || page === '/report' ? 'account' : null;
  // back arrow: one level up (a trip -> My trips, its options -> the trip, sign-in / privacy -> Account)
  const back = m ? (m[3] ? `/t/${m[2]}` : m[1] === 't' ? '/trips' : '/') : page === '/login' || page === '/privacy' || page === '/report' ? '/account' : undefined;
  // trip screens: two-line header with the trip's name (Live can set a better one with setHeaderTitle)
  const title = m ? (m[3] ? s.travelOptions : myTrips().find((x) => x.token === m[2])?.title ?? s.trip) : undefined;
  return (
    <div className="shell" lang={lang}>
      <Header lang={lang} onLang={() => setLang(lang === 'en' ? 'hi' : 'en')} back={back} title={title} />
      <CrashGuard lang={lang}>
      {page === '/trips' && <main className="trips-page"><MyTrips t={t} lang={lang} page /></main>}
      {page === '/alerts' && <Alerts lang={lang} />}
      {/* Account tab: sign in / profile, privacy, delete my data (the old header menu) */}
      {page === '/account' && <main className="account-page">
        <h1 className="page-h">{s.accountTitle}</h1><p className="muted">{s.accountSub}</p>
        <AccountPanel lang={lang} onLang={setLang} />
      </main>}
      {page === '/login' && <Login lang={lang} />}
      {page === '/privacy' && <Privacy lang={lang} />}
      {page === '/' && <Home t={t} lang={lang} />}
      {page === '/report' && <ReportBug lang={lang} />}
      {m && m[1] === 't' && !m[3] && <Live key={m[2]} token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 't' && m[3] && <Recovery key={m[2]} token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 'f' && <Live key={m[2]} token={m[2]} t={t} lang={lang} family />}
      <Onboarding lang={lang} />
      <MoveTrips lang={lang} />
      </CrashGuard>
      <ErrorToast lang={lang} show={errShown} onClose={() => setErrShown(false)} />
      {page !== '/privacy' && <footer className="foot"><a {...linkTo('/privacy')}>{acct(lang).privacy}</a><span>{acct(lang).footer}</span></footer>}
      <TabBar lang={lang} active={tab} signedIn={signedIn} />
    </div>
  );
}
