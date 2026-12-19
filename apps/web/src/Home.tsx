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

/** Opens the demo trip (sample data, labelled): POST /api/trips {demo}, remembered in My trips, then the trip screen. */
export async function startDemo(lang: Lang) {
  const r = await api.create({ demo: true, lang });
  tripsAdded(r, 'Demo: Delhi → Darbhanga', 'ticket', true);
  navigate(`/t/${r.token}`);
}

/** "Try a demo trip" link at the bottom of Home (the judges' path; sample data, labelled on the trip). */
export function DemoLink({ t, lang }: { t: Dict; lang: Lang }) {
  const s = shellText(lang);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function go() {
    setBusy(true); setErr('');
    try { await startDemo(lang); } catch (e: any) { setErr(e.message); setBusy(false); }
  }
  return <div className="demo-foot">
    <button type="button" className="link small demo-link" disabled={busy} onClick={go} title={t.demoHint}><Icon name="play" size={13} fill />{busy ? s.demoWait : t.demo}</button>
    {err && <p className="error small" role="alert">{err}</p>}
  </div>;
}

/**
 * Home (Figma): the "Add your ticket" card (PNR field, then Scan image | Paste SMS | Train number), the search (always
 * open: from, to, date, passengers, class, direct and one-change results with fares), then My trips with View all, and
 * a "Try a demo trip" link at the bottom.
 */
export function Home({ t, lang }: { t: Dict; lang: Lang }) {
  return (
    <main className="home">
      <AddTickets t={t} lang={lang} search={<Search t={t} lang={lang} />} />
      <MyTrips t={t} lang={lang} home />
      <DemoLink t={t} lang={lang} />
    </main>
  );
}
