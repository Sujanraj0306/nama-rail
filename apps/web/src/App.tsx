import { useState } from 'react';
import { dict, Lang } from './i18n';
import { Icon } from './Icon';
import { Home } from './Home';
import { Live } from './Live';
import { MyTrips } from './MyTrips';
import { linkTo, navigate, usePath } from './nav';
import { Recovery } from './Recovery';

export { navigate };
function useLang(): [Lang, (l: Lang) => void] { const [l, setL] = useState<Lang>((localStorage.getItem('nama:lang') as Lang) ?? 'en'); return [l, (x) => { localStorage.setItem('nama:lang', x); setL(x); }]; }

/** Routing and the header. Screens: Home (search + tickets), My trips, Live (/t/…), Recovery (/t/…/recovery), family view (/f/…). */
export default function App() {
  const path = usePath();
  const [lang, setLang] = useLang();
  const t = dict(lang);
  const m = path.match(/^\/(t|f)\/([A-Za-z0-9]+)(\/recovery)?/);
  return (
    <div className="shell" lang={lang}>
      <header className="top"><div className="top-in">
        <a className="logo" {...linkTo('/')}><span className="mark"><Icon name="train" size={17} /></span><span>Nama <b>Rail</b></span></a>
        <nav className="nav">
          <a className={`navlink ${path === '/trips' ? 'on' : ''}`} {...linkTo('/trips')}><Icon name="ticket" size={16} /><span>{t.navTrips}</span></a>
          <button className="lang" onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}>{lang === 'en' ? 'हिंदी' : 'English'}</button>
        </nav>
      </div></header>
      {!m && path === '/trips' && <main className="trips-page"><MyTrips t={t} lang={lang} page /></main>}
      {!m && path !== '/trips' && <Home t={t} lang={lang} />}
      {m && m[1] === 't' && !m[3] && <Live key={m[2]} token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 't' && m[3] && <Recovery key={m[2]} token={m[2]} t={t} lang={lang} />}
      {m && m[1] === 'f' && <Live key={m[2]} token={m[2]} t={t} lang={lang} family />}
    </div>
  );
}
