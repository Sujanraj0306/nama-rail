import type { TransferInfo } from '@nama/engine';
import { Icon } from './Icon';
import { Dict, Lang } from './i18n';
import { transferText } from './transfer';

/**
 * Between two trains that use different stations: how far and how long by road, approximate cab, auto and bus fares,
 * and Google Maps directions. Self-contained (props only), so the trip screen can place it anywhere.
 */
export function TransferCard({ tr, t, lang }: { tr: TransferInfo; t: Dict; lang: Lang }) {
  const x = transferText(tr, t, lang);
  return (
    <section className="transfer-card" aria-label={x.label}>
      <div className="tc-head">
        <span className="tc-ic" aria-hidden="true"><Icon name="car" size={18} /></span>
        <span className="tc-title"><small className="over">{t.trByRoad}</small><b>{x.route}</b></span>
      </div>
      <p className="tc-line">{x.line}{x.estimate && <span className="flag">{t.trEstimate}</span>}</p>
      <p className="small muted">{x.allow}</p>
      <ul className="tc-fares" aria-label={`${t.trFares} (${t.trApprox})`}>
        {x.fares.map((f) => <li key={f.key}><span className="muted">{f.label}</span><b>{f.text}</b></li>)}
      </ul>
      <p className="small muted">{t.trFareNote}</p>
      {tr.directionsUrl && (
        <a className="btn secondary tc-go" href={tr.directionsUrl} target="_blank" rel="noopener noreferrer">
          <Icon name="navigation" size={16} />{t.directions}<span className="sr-only"> ({t.trOpensMaps})</span>
        </a>
      )}
    </section>
  );
}
