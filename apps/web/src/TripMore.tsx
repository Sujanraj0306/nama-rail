/**
 * Trip screen, More tab ("Journey tools", Figma "4-more-tab"): one row per tool with a cream action button. Every row
 * uses what the trip screen already has: the alert and call switches, the family link, the calendar file, the screen-on
 * and offline settings, the change by road (TransferCard) and the travel options (Recovery).
 */
import { useState } from 'react';
import type { ConnectionResult } from '@nama/engine';
import type { TripView } from './api';
import type { Dict, Lang } from './i18n';
import { tripScreenText } from './i18n-tripscreen';
import { Icon } from './Icon';
import { BottomSheet } from './BottomSheet';
import { OfflineReady, WakeLockToggle } from './OfflinePanel';
import { TransferCard } from './TransferCard';
import { pretty } from './flow';

export function TripMore({ view, conns, token, t, lang, tracking, onAlerts, onTransfer, onCalendar, onOptions }: {
  view: TripView; conns: ConnectionResult[]; token: string; t: Dict; lang: Lang; tracking: boolean;
  onAlerts: () => void; onTransfer: () => void; onCalendar: () => void; onOptions: () => void;
}) {
  const x = tripScreenText(lang);
  const [sheet, setSheet] = useState<'tracking' | 'transfer' | null>(null);
  const familyUrl = view.family ? `/f/${view.family}` : '';
  const tr = conns.find((c) => c.transfer)?.transfer;
  const trAt = conns.find((c) => c.transfer);
  const row = (icon: string, [title, sub, btn]: string[], onClick: () => void, extra?: string, disabled?: boolean) => (
    <div className="tool-row card">
      <Icon name={icon} size={22} />
      <div className="tool-txt"><b>{title}</b><span>{extra ?? sub}</span></div>
      <button className="secondary btn-sm" disabled={disabled} onClick={onClick}>{btn}</button>
    </div>
  );
  return (
    <div className="trip-more">
      {row('bell', x.tools.alerts, onAlerts)}
      {row('share', x.tools.share, () => { if (familyUrl) window.open(familyUrl, '_blank', 'noopener'); }, familyUrl ? undefined : x.noShare, !familyUrl)}
      {row('calendar', x.tools.calendar, onCalendar, x.trains(view.legs.length))}
      {row('list', x.tools.tracking, () => setSheet('tracking'))}
      {row('transfer', x.tools.transfer, () => (tr ? setSheet('transfer') : onTransfer()),
        tr && trAt ? x.transferHere(pretty(view.legs[trAt.index]?.toName, view.legs[trAt.index]?.to), pretty(view.legs[trAt.index + 1]?.fromName, view.legs[trAt.index + 1]?.from)) : undefined)}
      {row('trainFront', x.tools.options, onOptions)}
      <BottomSheet open={sheet === 'tracking'} onClose={() => setSheet(null)} labelledBy="trk-sheet-h" closeLabel={lang === 'hi' ? 'बंद करें' : 'Close'}>
        <h2 id="trk-sheet-h">{x.trackingTitle}</h2>
        <WakeLockToggle t={t} tracking={tracking}><OfflineReady view={view} token={token} t={t} lang={lang} /></WakeLockToggle>
      </BottomSheet>
      <BottomSheet open={sheet === 'transfer' && !!tr} onClose={() => setSheet(null)} label={x.tools.transfer[0]} closeLabel={lang === 'hi' ? 'बंद करें' : 'Close'}>
        {tr && <TransferCard tr={tr} t={t} lang={lang} />}
      </BottomSheet>
    </div>
  );
}
