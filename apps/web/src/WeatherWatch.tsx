import type { WeatherView } from './api';
import { Icon } from './Icon';
import { Dict, Lang, time } from './i18n';
import { OPEN_METEO_URL, weatherShown, WX_ICON, wxIcon, wxText } from './weather';

/**
 * "Weather watch": its own card under the risk line, only when the forecast along the route meets a threshold (fog, rain,
 * storm, heat, snow; landslide / flood watch from 48 h of rain), or an official warning (NDMA SACHET) covers a station on
 * the route. Worded as a risk, never a delay; the connection level above never changes because of it. Credits
 * Open-Meteo (or says sample); official text is shown exactly as published, with its source.
 */
export function WeatherWatch({ weather, now, t, lang }: { weather?: WeatherView; now?: number; t: Dict; lang: Lang }) {
  const w = weatherShown(weather, now);
  if (!w) return null;
  const official = w.official ?? [];
  const hasItems = w.items.length > 0;
  return (
    <section className={`card slim wx ${w.level}`} aria-labelledby="wx-title">
      <div className="wx-head">
        <span className="wx-ic"><Icon name={hasItems ? wxIcon(w) : 'official'} size={20} /></span>
        <h3 id="wx-title">{t.wxTitle}</h3>
        {hasItems && <span className={`wx-pill ${w.level}`}>{t.wxLevel[w.level]}</span>}
      </div>
      {hasItems && (
        <ul className="wx-items">
          {w.items.map((i) => <li key={`${i.legId}-${i.kind}-${i.place}`}>{w.items.length > 1 && <Icon name={WX_ICON[i.kind] ?? 'info'} size={16} />}<span>{wxText(i, lang)}</span></li>)}
        </ul>
      )}
      {official.length > 0 && (
        <div className="wx-official">
          <h4><Icon name="official" size={16} />{t.wxOfficial}</h4>
          <ul>
            {official.map((o, k) => (
              <li key={k}>
                <p className="wx-official-text" lang={o.lang || undefined}>{o.text}</p>
                <p className="small muted">{t.wxOfficialUntil(o.place, time(o.until, lang))} <a href={o.sourceUrl} target="_blank" rel="noopener noreferrer">{t.wxOfficialSource(o.source)}</a></p>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="wx-risk small">{t.wxRisk}</p>
      {hasItems && (
        <p className="wx-foot small muted">
          {w.sample ? <span className="src-tag demo">{t.wxSample}</span> : <span>{t.wxChecked(time(w.checkedAt, lang))}</span>}
          <a href={OPEN_METEO_URL} target="_blank" rel="noopener noreferrer">{w.sample ? t.wxCreditSample : t.wxCredit}</a>
        </p>
      )}
    </section>
  );
}
