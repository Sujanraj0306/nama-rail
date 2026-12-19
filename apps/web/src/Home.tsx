import { useState } from 'react';
import { api, tripsAdded } from './api';
import { Dict, Lang } from './i18n';
import { Icon } from './Icon';
import { MyTrips } from './MyTrips';
import { navigate } from './nav';
import { Search } from './Search';
import { AddTickets } from './Tickets';

/**
 * Home: add your tickets (PNR) first, search trains below it, then the demo and your trips.
 * Phones: one column in that order. Laptops: tickets and search on the left, the demo and your trips on the right.
 */
export function Home({ t, lang }: { t: Dict; lang: Lang }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function demo() {
    setBusy(true); setErr('');
    try {
      const r = await api.create({ demo: true, lang });
      tripsAdded(r, 'Demo: Delhi → Darbhanga', 'ticket', true);
      navigate(`/t/${r.token}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <main className="home">
      <section className="hero">
        <span className="eyebrow"><Icon name="shield" size={14} />{t.eyebrow}</span>
        <h1 className="tagline">{t.tagline}</h1>
        <p className="lede">{t.lede}</p>
        {/* on a phone the demo button sits two screens down: a short way to it at the top */}
        <button className="link demo-link" disabled={busy} onClick={demo}><Icon name="play" size={14} fill />{t.demoLink}</button>
        <ul className="points">{t.points.map((x, i) => <li key={x}><span className="tick"><Icon name={['bell', 'wifiOff', 'undo'][i]} size={15} /></span>{x}</li>)}</ul>
      </section>
      <div className="home-main">
        <AddTickets t={t} lang={lang} />
        <Search t={t} lang={lang} />
      </div>
      <div className="home-side">
        <div className="or">{t.or}</div>
        <button className="secondary wide" disabled={busy} onClick={demo}><Icon name="play" size={15} fill />{t.demo}</button>
        <p className="muted center small">{t.demoHint}</p>
        {err && <p className="error" role="alert">{err}</p>}
        <MyTrips t={t} lang={lang} />
      </div>
    </main>
  );
}
