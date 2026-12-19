/**
 * Trip screen: the "WhatsApp updates" switch (per trip, default off, signed-in users only). In limited testing: only
 * the joined tester's number may turn it on (the server says so: `allowed`); everyone else sees it disabled. When on,
 * it shows how to join the Twilio WhatsApp sandbox (join words and number from /api/config).
 */
import { useEffect, useState } from 'react';
import { api, type AppConfig } from './api';
import { loadConfig } from './flags';
import { session } from './session';
import type { Lang } from './i18n';

const W = {
  en: {
    title: 'WhatsApp updates', sub: 'Alerts for this trip on WhatsApp: changes, your station coming, weather, cancellations.',
    limited: 'WhatsApp updates are in limited testing.', signIn: 'Sign in to get WhatsApp updates.',
    join: (j: string, n: string) => `Send  ${j}  to ${n} on WhatsApp`, open: 'Open WhatsApp', stop: 'Send STOP there to stop them.', failed: 'Could not change this. Try again.',
  },
  hi: {
    title: 'WhatsApp अपडेट', sub: 'इस यात्रा के अलर्ट WhatsApp पर: बदलाव, आपका स्टेशन आने वाला, मौसम, रद्द ट्रेन।',
    limited: 'WhatsApp अपडेट अभी सीमित टेस्टिंग में हैं।', signIn: 'WhatsApp अपडेट के लिए साइन इन करें।',
    join: (j: string, n: string) => `WhatsApp पर ${n} को  ${j}  भेजें`, open: 'WhatsApp खोलें', stop: 'रोकने के लिए वहाँ STOP भेजें।', failed: 'बदल नहीं सका। फिर कोशिश करें।',
  },
};

/** '+17372508034' -> '+1 737 250 8034' (other numbers as given). */
export const prettyNumber = (n: string) => (/^\+1\d{10}$/.test(n) ? `+1 ${n.slice(2, 5)} ${n.slice(5, 8)} ${n.slice(8)}` : n);
/** wa.me link that opens WhatsApp with the join words typed. */
export const joinLink = (n: string, join: string) => `https://wa.me/${n.replace(/\D/g, '')}?text=${encodeURIComponent(join)}`;

export function WhatsAppUpdates({ token, lang }: { token: string; lang: Lang }) {
  const w = W[lang === 'hi' ? 'hi' : 'en'];
  const [signedIn, setSignedIn] = useState(session.isSignedIn());
  const [st, setSt] = useState<{ on: boolean; allowed: boolean } | null>(null);
  const [cfg, setCfg] = useState<AppConfig['twilioWa']>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => session.subscribe(() => setSignedIn(session.isSignedIn())), []);
  useEffect(() => { loadConfig().then((c) => setCfg(c.twilioWa)).catch(() => {}); }, []);
  useEffect(() => {
    let live = true;
    if (!signedIn) { setSt(null); return; }
    api.tripWhatsapp(token).then((s) => { if (live) setSt(s); }).catch(() => { if (live) setSt({ on: false, allowed: false }); });
    return () => { live = false; };
  }, [token, signedIn]);

  const allowed = !!st?.allowed;
  const number = cfg?.number || '+17372508034', join = cfg?.join || 'join twilio-trial';
  async function flip(on: boolean) {
    setBusy(true); setErr('');
    try { setSt(await api.setTripWhatsapp(token, on)); } catch { setErr(w.failed); }
    setBusy(false);
  }
  return (
    <div className="card slim wa-updates">
      <label className="toggle"><span><b>{w.title}</b><br /><small className="muted">{!signedIn ? w.signIn : allowed ? w.sub : w.limited}</small></span>
        <input type="checkbox" aria-label={w.title} checked={!!st?.on} disabled={!allowed || busy} onChange={(e) => flip(e.target.checked)} /></label>
      {allowed && (
        <p className="small">{w.join(join, prettyNumber(number))}<br />
          <a className="btn" href={joinLink(number, join)} target="_blank" rel="noopener noreferrer">{w.open}</a> <small className="muted">{w.stop}</small></p>
      )}
      {err && <p className="small muted">{err}</p>}
    </div>
  );
}
