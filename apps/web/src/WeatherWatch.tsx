import type { WeatherView } from './api';
import { Icon } from './Icon';
import { Dict, Lang, time } from './i18n';
import { OPEN_METEO_URL, weatherShown, WX_ICON, wxIcon, wxText } from './weather';

/**
 * "Weather watch": its own card under the risk line, only when the forecast along the route meets a threshold. Worded as
 * a risk, never a delay; the connection level above never changes because of it. Credits Open-Meteo (or says sample).
 */
export function WeatherWatch({ weather, now, t, lang }: { weather?: WeatherView; now?: number; t: Dict; lang: Lang }) {
  const w = weatherShown(weather, now);
  if (!w) return null;
  return (
    <section className={`card slim wx ${w.level}`} aria-labelledby="wx-title">
      <div className="wx-head">
        <span className="wx-ic"><Icon name={wxIcon(w)} size={20} /></span>
        <h3 id="wx-title">{t.wxTitle}</h3>
        <span className={`wx-pill ${w.level}`}>{t.wxLevel[w.level]}</span>
      </div>
      <ul className="wx-items">
        {w.items.map((i) => <li key={`${i.legId}-${i.kind}`}>{w.items.length > 1 && <Icon name={WX_ICON[i.kind] ?? 'info'} size={16} />}<span>{wxText(i, lang)}</span></li>)}
      </ul>
      <p className="wx-risk small">{t.wxRisk}</p>
      <p className="wx-foot small muted">
        {w.sample ? <span className="src-tag demo">{t.wxSample}</span> : <span>{t.wxChecked(time(w.checkedAt, lang))}</span>}
        <a href={OPEN_METEO_URL} target="_blank" rel="noopener noreferrer">{w.sample ? t.wxCreditSample : t.wxCredit}</a>
      </p>
    </section>
  );
}
