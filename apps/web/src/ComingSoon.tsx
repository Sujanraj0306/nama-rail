import { acct } from './i18n-account';
import type { Lang } from './i18n';
import { Icon } from './Icon';
import './account.css';

/**
 * Shown while WhatsApp is off (GET /api/config waEnabled false): on the sign-in screen, in the menu, and once after the
 * first trip is added (Onboarding.tsx). Alerts go by push notification and in-app banners meanwhile.
 */
export function ComingSoon({ lang, onClose, id = 'wa-soon' }: { lang: Lang; onClose?: () => void; id?: string }) {
  const t = acct(lang);
  return (
    <section className="soon" role="note" aria-labelledby={`${id}-h`} aria-describedby={`${id}-p`}>
      <div className="soon-head">
        <span className="wa-badge small"><Icon name="whatsapp" size={18} /></span>
        <b id={`${id}-h`}>{t.soonTitle}</b>
        <span className="soon-pill">{t.soonBadge}</span>
        {onClose && <button className="soon-x" aria-label={t.close} onClick={onClose}><Icon name="x" size={16} /></button>}
      </div>
      <p id={`${id}-p`} className="small">{t.soonText}</p>
    </section>
  );
}
