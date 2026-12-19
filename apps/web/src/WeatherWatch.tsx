import type { WeatherView } from './api';
import { Icon } from './Icon';
import { Dict, Lang, time } from './i18n';
import { OPEN_METEO_URL, weatherCard, WX_ICON, wxIcon, wxText } from './weather';

/**
 * "Weather watch": its own card under the risk line. A hazard when the forecast along the route meets a threshold (fog,
 * rain, storm, heat, snow; landslide / flood watch from 48 h of rain), or an official warning (NDMA SACHET) covers a
 * station on the route. On a real trip with no hazard it says so ("No weather risk on your route · checked HH:MM"), and
 * before the first check (24 h before the train) when it will be checked; the demo shows only its labelled sample. Worded as a risk, never a delay; the connection level above never changes because of it. Credits
 * Open-Meteo (or says sample); official text is shown exactly as published, with its source.
 */
export function WeatherWatch({ weather, now, t, lang, demo, firstDep, lastArr }: { weather?: WeatherView; now?: number; t: Dict; lang: Lang; demo?: boolean; firstDep?: number; lastArr?: number }) {
  const card = weatherCard(weather, now, { demo, firstDep, lastArr });
  if (!card) return null;
  if (card.mode !== 'hazard') return (
    <section className="card slim wx none" aria-labelledby="wx-title">
      <div className="wx-head">
        <span className="wx-ic"><Icon name={card.mode === 'clear' ? 'check' : 'clock'} size={20} /></span>
        <h3 id="wx-title">{t.wxTitle}</h3>
      </div>
      <p className="wx-clear small">{card.mode === 'clear' ? t.wxClear(time(card.checkedAt, lang)) : card.soon ? t.wxChecking : t.wxPending}</p>
      {card.mode === 'clear' && <p className="wx-foot small muted"><a href={OPEN_METEO_URL} target="_blank" rel="noopener noreferrer">{t.wxCredit}</a></p>}
    </section>
  );
  const w = card.w;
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
