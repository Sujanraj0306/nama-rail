import './screens-home.css';
import { useState } from 'react';
import { api, tripsAdded } from './api';
import { Dict, Lang } from './i18n';
import { Icon } from './Icon';
import { MyTrips } from './MyTrips';
import { navigate } from './nav';
import { Search } from './Search';
import { AddTickets } from './Tickets';
import { shellText } from './i18n-shell';
import { homeText } from './i18n-home';

/** Opens the demo trip (sample data, labelled): POST /api/trips {demo}, remembered in My trips, then the trip screen. */
export async function startDemo(lang: Lang) {
  const r = await api.create({ demo: true, lang });
  tripsAdded(r, 'Demo: Delhi → Darbhanga', 'ticket', true);
  navigate(`/t/${r.token}`);
}

/** "Try demo" chip in the Home header. */
export function DemoChip({ t, lang }: { t: Dict; lang: Lang }) {
  const s = shellText(lang);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function go() {
    setBusy(true); setErr('');
    try { await startDemo(lang); } catch (e: any) { setErr(e.message); setBusy(false); }
  }
  return <>
    <button className="chip demo-chip" disabled={busy} onClick={go} title={t.demoHint}><Icon name="play" size={13} fill />{busy ? s.demoWait : s.tryDemo}</button>
    {err && <p className="toast" role="alert">{err}</p>}
  </>;
}

/**
 * Home (Figma): the PNR field with Scan image and Paste SMS, the full-width "Search trains" button (it opens the search:
 * from, to, date, passengers, class, direct and one-change results with fares), "Add by train number", then My trips
 * with View all. The demo is the "Try demo" chip in the header (and a button while there are no trips).
 */
export function Home({ t, lang }: { t: Dict; lang: Lang }) {
  const h = homeText(lang);
  // a search made earlier in this tab comes back open, with its results
  const [open, setOpen] = useState(() => { try { return !!sessionStorage.getItem('nama:search'); } catch { return false; } });
  return (
    <main className="home">
      <AddTickets t={t} lang={lang} search={open
        ? <Search t={t} lang={lang} onClose={() => setOpen(false)} />
        : <button className="primary wide search-open" aria-expanded={false} onClick={() => setOpen(true)}><Icon name="search" size={19} /><span>{h.searchOpen}</span><Icon name="arrow" size={18} /></button>} />
      <MyTrips t={t} lang={lang} home />
    </main>
  );
}
