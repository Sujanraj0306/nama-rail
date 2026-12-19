import type { LegView } from './api';
import { Icon } from './Icon';
import { Dict, Lang, time } from './i18n';
import { trainFacts, wxText } from './weather';

/**
 * Train facts beat forecasts: when the live running status says a train is cancelled, diverted or rescheduled, it is
 * shown first on the trip screen, with the railway's own words. Only from the live feed, never inferred.
 */
export function TrainFacts({ legs, t, lang }: { legs?: LegView[]; t: Dict; lang: Lang }) {
  const facts = trainFacts(legs);
  if (!facts.length) return null;
  return (
    <>
      {facts.map((f) => (
        <section key={f.legId} className={`card slim fact ${f.kind}`} role="alert" aria-labelledby={`fact-${f.legId}`}>
          <div className="wx-head">
            <span className="wx-ic"><Icon name="warn" size={20} /></span>
            <h3 id={`fact-${f.legId}`}>{t.factTitle[f.kind]} · {f.trainNo}</h3>
          </div>
          <p className="fact-text">{wxText(f, lang)}</p>
          {f.feedText && <p className="small">{t.factFeed(f.feedText)}</p>}
          <p className="small muted">{t.factSource(time(f.at, lang))}</p>
        </section>
      ))}
    </>
  );
}
