import { useEffect, useState } from 'react';
import { arrivalText, type ArrivalView } from '@nama/engine';
import { buzz, buzzStep, dueStation, loadFired, saveFired, thresholdFor } from './arrivalBanner';
import { acct } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import './account.css';

/**
 * "Lucknow in about 20 min. Get ready to get down." Shown on the Live screen when a station where the passenger
 * gets down is 20 minutes away or less: from the server's view.arrivals, or offline from the phone's GPS estimate.
 * Buzzes and chimes once per station and threshold (kept in localStorage, so a reload does not buzz again).
 */
export function StationBanner({ token, arrivals, lang }: { token: string; arrivals: ArrivalView[] | undefined; lang: Lang }) {
  const a = dueStation(arrivals);
  const t = acct(lang);
  const mark = a ? `${a.code}:${thresholdFor(a.minutesAway)}` : '';
  const [hidden, setHidden] = useState('');
  useEffect(() => {
    if (!a) return;
    const r = buzzStep(loadFired(token), a);
    if (r.buzz) { saveFired(token, r.fired); buzz(); }
  }, [token, mark]);
  if (!a || hidden === mark) return null;
  const text = arrivalText({ name: a.name, minutes: Math.max(1, a.minutesAway), final: a.final }, lang);
  const m = /^(.*?[.।])\s+(.+)$/.exec(text); // first sentence bold (no lookbehind: older Safari cannot parse it)
  const head = m ? m[1] : text, rest = m ? m[2] : '';
  return (
    <section className="arrive-banner" role="status" aria-live="polite">
      <span className="arrive-ic"><Icon name="pin" size={22} /></span>
      <div className="arrive-txt">
        <small>{t.stationSoon}</small>
        <strong>{head}</strong>
        {rest && <span>{rest}</span>}
      </div>
      <button className="arrive-x" aria-label={t.dismiss} onClick={() => setHidden(mark)}><Icon name="x" size={18} /></button>
    </section>
  );
}
