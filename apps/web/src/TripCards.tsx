/**
 * Under the map: one card per train, in order, and between two trains the change (one coloured line: station, time to
 * change, level; a change by road also gets Group 4's TransferCard). Each card: train number and name, departure and
 * arrival, status, last station, platforms, reliability, and on a missed change the refund (TDR) button.
 */
import { Fragment, useEffect, useState } from 'react';
import type { ConnectionResult } from '@nama/engine';
import { api, LegView } from './api';
import { checkedText } from './flow';
import { Dict, Lang, LEVEL_UI, time } from './i18n';
import { tripText } from './i18n-trip';
import { Icon } from './Icon';
import { navigate } from './nav';
import type { OfflineSummary } from './offline';
import { TransferCard } from './TransferCard';
import { changeLine, connAfter, dayOf, lastStationText, legTimes, MIN_RUNS, platformItems, refundUrl, reliabilityLine, showRefund, trainStatus, type TrainRecord } from './trip';

const lvStyle = (c: ConnectionResult) => ({ '--lv': LEVEL_UI[c.level].color, '--lv-tint': LEVEL_UI[c.level].tint, '--lv-ink': LEVEL_UI[c.level].ink }) as any;

export function TrainCards({ legs, conns, token, t, lang, family, est }: {
  legs: LegView[]; conns: ConnectionResult[]; token: string; t: Dict; lang: Lang; family?: boolean;
  /** offline: the phone's estimate for the train it is on (delay, last station) */
  est?: Pick<OfflineSummary, 'legId' | 'delayMin' | 'last'> | null;
}) {
  const x = tripText(lang);
  return (
    <section className="trains" aria-label={x.trains}>
      {legs.map((l, i) => {
        const c = connAfter(conns, i);
        const mine = est && est.legId === l.id ? est : undefined;
        return (
          <Fragment key={l.id}>
            <TrainCard l={l} n={i + 1} t={t} lang={lang} est={mine} refund={!family && c && showRefund(c) ? refundUrl(token, conns.indexOf(c)) : undefined} />
            {c && <ChangeLine c={c} legs={legs} lang={lang} />}
            {/* a change between two different stations by road: distance, time, approx. fares, directions (Group 4) */}
            {c?.transfer && <TransferCard tr={c.transfer} t={t} lang={lang} />}
          </Fragment>
        );
      })}
    </section>
  );
}

function TrainCard({ l, n, t, lang, est, refund }: { l: LegView; n: number; t: Dict; lang: Lang; est?: Pick<OfflineSummary, 'delayMin' | 'last'>; refund?: string }) {
  const x = tripText(lang);
  const estD = est ? (est.delayMin ?? null) : undefined; // offline with no estimate yet: no old reading shown as current
  const s = trainStatus(l, lang, estD);
  const tm = legTimes(l, lang, estD);
  const last = lastStationText(l, lang, est?.last);
  const pf = platformItems(l, lang);
  return (
    <article className="tcard" data-train={l.trainNo} aria-label={`${x.trainN(n)}: ${l.trainNo} ${l.trainName ?? ''}`}>
      <div className="tk-head">
        <div className="tk-id">
          <small className="over">{x.trainN(n)} · {l.trainNo}{l.pnr ? ` · PNR ${l.pnr}` : ''}</small>
          <h3>{l.trainName ?? l.trainNo}</h3>
        </div>
        <span className={`delay ${s.kind}`} data-status={s.kind}>{s.text}{s.estimate ? ` (${x.estimate})` : ''}</span>
      </div>
      <div className="tk-times">
        <div className="tk-end"><b>{tm.dep}</b><span>{tm.from}</span><small>{dayOf(l.schedDep, lang)}</small></div>
        <span className="tk-track" aria-hidden="true"><Icon name="train" size={16} /></span>
        <div className="tk-end to"><b>{tm.arr}</b><span>{tm.to}</span><small className={tm.expectedArr ? 'exp' : ''}>{tm.expectedArr ?? dayOf(l.schedArr, lang)}</small></div>
      </div>
      {(last || pf.length > 0) && (
        <ul className="tk-facts">
          {last && <li><Icon name="pin" size={14} /><span>{last}</span></li>}
          {pf.map((p) => <li key={p.label} className={p.live ? '' : 'tt'}><Icon name="hash" size={14} /><span>{p.label}: <b>{p.text}</b></span></li>)}
        </ul>
      )}
      <Reliability l={l} lang={lang} labelled={l.scheduleSource === 'demo'} />
      {(l.scheduleSource || l.checkedAt) && (
        <div className="leg-src small">
          {l.scheduleSource && <span className={`src-tag ${l.scheduleSource}`}>{t.schedSrc[l.scheduleSource] ?? l.scheduleSource}</span>}
          {l.checkedAt && <span className="muted">{t.schedSrc.live} · {checkedText(l.checkedAt, Date.now(), (v) => time(v, lang), lang)}</span>}
        </div>
      )}
      {refund && <button className="refund-btn" onClick={() => navigate(refund)}><Icon name="rupee" size={16} />{x.claimTdr}<Icon name="arrow" size={16} /></button>}
    </article>
  );
}

/** 'On time 80%' with a small bar and the average delay; else the 3-month average; else our record (sample on the demo). */
function Reliability({ l, lang, labelled }: { l: LegView; lang: Lang; labelled?: boolean }) {
  const x = tripText(lang);
  const [rec, setRec] = useState<TrainRecord | null>(null);
  const need = !(l.reliability && l.reliability.runs >= MIN_RUNS) && !l.history?.runs;
  useEffect(() => { if (need) api.record(l.trainNo).then(setRec).catch(() => {}); }, [l.trainNo, need]);
  const r = reliabilityLine(l, lang, need ? rec : null);
  if (!r) return null;
  const col = r.pct === undefined ? '' : r.pct >= 80 ? LEVEL_UI.green.color : r.pct >= 50 ? LEVEL_UI.amber.color : LEVEL_UI.orange.color;
  return (
    <div className="rel">
      <div className="rel-top">
        <small className="over">{x.reliability}</small>
        {r.sample && !labelled && <span className="pill">{x.sample}</span>}{/* the demo card already says Sample data once */}
        {r.rating && <span className="rel-rate"><Icon name="star" size={12} fill />{x.rating(r.rating)}</span>}
      </div>
      {r.pct !== undefined ? (
        <>
          <div className="rel-row">
            <b>{r.head}</b>
            <span className="rel-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={r.pct} aria-label={r.head}><span style={{ width: `${r.pct}%`, background: col }} /></span>
          </div>
          {r.sub && <small className="muted">{r.sub}</small>}
        </>
      ) : <span className="rel-avg">{r.head}</span>}
    </div>
  );
}

/** The one coloured line for a change: 'Change at Lucknow · 1 h 50 min to change · Tight'. */
function ChangeLine({ c, legs, lang }: { c: ConnectionResult; legs: LegView[]; lang: Lang }) {
  const x = changeLine(c, legs, lang);
  return (
    <div className="change-line" data-level={c.level} style={lvStyle(c)} role="group" aria-label={x.text}>
      <span className="cl-dot" aria-hidden="true" />
      <span className="cl-main"><b>{x.head}</b><span>{x.detail}</span></span>
      <span className="cl-level">{x.levelName}</span>
    </div>
  );
}

/** The refund (TDR) button for the top status card: same action as the Recovery screen's refund tab. */
export function RefundButton({ token, index, lang }: { token: string; index: number; lang: Lang }) {
  return <button className="refund-btn" onClick={() => navigate(refundUrl(token, index))}><Icon name="rupee" size={16} />{tripText(lang).claimTdr}<Icon name="arrow" size={16} /></button>;
}
