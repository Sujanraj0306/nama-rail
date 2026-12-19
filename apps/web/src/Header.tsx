import { ReactNode, useEffect, useState } from 'react';
import type { Lang } from './i18n';
import { shellText } from './i18n-shell';
import { Icon } from './Icon';
import { linkTo } from './nav';

/** A screen can set the header's page title (two-line header): setHeaderTitle('Fog Mode · Demo'); null goes back to the default. */
let override: string | null = null;
const subs = new Set<() => void>();
export function setHeaderTitle(title: string | null) { override = title; subs.forEach((f) => f()); }
function useOverride() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return override;
}

/** Nama Rail logo: train icon, "Nama" navy, "Rail" teal. */
export function Logo() {
  return <a className="logo" {...linkTo('/')}><span className="mark"><Icon name="trainFront" size={22} /></span><span>Nama <b>Rail</b></span></a>;
}

/**
 * Header band (pale blue-grey): back arrow (when `back` is a path), the logo or a two-line title ("Nama Rail" small +
 * `title`), an optional `extra` slot (Home: the "Try demo" chip) and the translate-icon language button on the right.
 */
export function Header({ lang, onLang, back, title, extra }: { lang: Lang; onLang: () => void; back?: string; title?: string; extra?: ReactNode }) {
  const s = shellText(lang);
  const shown = useOverride() ?? title;
  return (
    <header className="top"><div className="top-in">
      {back && <a className="hdr-back" aria-label={s.back} {...linkTo(back)}><Icon name="arrowLeft" size={22} /></a>}
      {shown
        ? <div className="hdr-title"><a className="hdr-app" {...linkTo('/')}>{s.appName}</a><strong>{shown}</strong></div>
        : <Logo />}
      <div className="hdr-actions">
        {extra}
        <button className="lang" aria-label={s.langTo} title={s.langTitle} onClick={onLang}><Icon name="translate" size={20} /></button>
      </div>
    </div></header>
  );
}

export type MainTab = 'home' | 'trips' | 'alerts' | 'account';

/** Bottom tab bar on every screen: Home, My trips, Alerts, Account; the active one in a pill. */
export function TabBar({ lang, active, signedIn }: { lang: Lang; active: MainTab | null; signedIn?: boolean }) {
  const s = shellText(lang);
  const tabs: [MainTab, string, string, string][] = [['home', '/', 'home', s.home], ['trips', '/trips', 'ticket', s.trips], ['alerts', '/alerts', 'bell', s.alerts], ['account', '/account', 'account', s.account]];
  return (
    <nav className="tabbar" aria-label={s.mainNav}>
      {tabs.map(([id, to, icon, label]) => (
        <a key={id} className={`tabbar-item tab-${id} ${active === id ? 'on' : ''} ${id === 'account' && signedIn ? 'in' : ''}`} aria-current={active === id ? 'page' : undefined} {...linkTo(to)}>
          <span className="tabbar-pill"><Icon name={icon} size={22} />{id === 'account' && signedIn && <span className="on-dot" aria-hidden="true" />}</span>
          <span className="tabbar-label">{label}</span>
        </a>
      ))}
    </nav>
  );
}
