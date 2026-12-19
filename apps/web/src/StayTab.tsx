import { useState } from 'react';
import type { Hotel, Stay, WebResult } from './api';
import { checkedText } from './flow';
import { Dict, Lang, time } from './i18n';
import { Icon } from './Icon';
import { RouteMap } from './RouteMap';
import { attributionOf, distText, hotelLinks, letterAvatar, mapPins, priceLevelText, priceLine, stationLinks, webResults } from './stay';
import { tripScreenText } from './i18n-tripscreen';

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;
const ROOMS_FIRST = 3;

/**
 * "Stay the night" at the station where the passenger is stuck, any station in India:
 * the retiring room first, three station buttons that always work (Google Maps, Booking.com, MakeMyTrip),
 * rooms found by a web search (with the price the site shows, when it shows one in rupees), then hotels near the
 * station from Google Maps or OpenStreetMap. Only OpenStreetMap hotels go on our map (Google's terms).
 * `slow`: the lookups took too long and the app stopped asking.
 */
export function StayTab({ stay, at, atName, slow, t, lang }: { stay: Stay | undefined; at: string; atName: string; slow: boolean; t: Dict; lang: Lang }) {
  const s = stay ?? {};
  const night = s.night ?? Date.now();
  const links = stationLinks(s, atName || at, night);
  const hotels = s.hotels ?? [];
  const pins = mapPins(hotels);
  const onMap = new Set(pins.map((p) => p.label));
  const attribution = attributionOf(s);
  const web = s.web;
  const results = webResults(web);
  // three room cards first, the rest on a tap: on a phone the hotels near the station (with walks) stay close
  const [allRooms, setAllRooms] = useState(false);
  const shown = allRooms ? results : results.slice(0, ROOMS_FIRST);

  return (
    <div className="stay">
      <RetiringCard stay={s} atName={atName || at} t={t} lang={lang} />

      <nav className="stay-links" aria-label={t.searchNear}>
        <a className="btn secondary gmaps" href={links.googleMapsUrl} {...NEW_TAB}><Icon name="map" size={17} />{t.gmapsHotels}<Icon name="external" size={14} /></a>
        <a className="btn secondary" href={links.bookingUrl} {...NEW_TAB}>Booking.com<Icon name="external" size={14} /></a>
        <a className="btn secondary" href={links.mmtUrl} {...NEW_TAB}>MakeMyTrip<Icon name="external" size={14} /></a>
      </nav>

      {web && (
        <section className="stay-sec rooms" aria-labelledby="rooms-h">
          <div className="sec-head">
            <h3 id="rooms-h"><Icon name="globe" size={18} />{t.roomsOnline}</h3>
            {results.length > 0 && web.checkedAt ? <span className="small muted">{checkedText(web.checkedAt, Date.now(), (x) => time(x, lang), lang)}</span> : null}
          </div>
          {results.length ? <>
            <p className="small muted">{t.roomsOnlineSub}</p>
            <div className="stay-grid">{shown.map((r) => <WebCard key={r.url} r={r} t={t} lang={lang} />)}</div>
            {results.length > shown.length && <button className="link" onClick={() => setAllRooms(true)}>{t.showAll(results.length)}<Icon name="down" size={16} /></button>}
          </> : web.pending && !slow
            ? <p className="quiet small" role="status"><span className="spin" aria-hidden="true" />{t.findingRooms}</p>
            : <p className="small muted">{web.source === 'none' ? t.roomsOff : t.roomsNone}</p>}
        </section>
      )}

      <section className="stay-sec hotels" aria-labelledby="hotels-h">
        <div className="sec-head"><h3 id="hotels-h"><Icon name="bed" size={18} />{t.hotels}</h3></div>
        {pins.length > 0 && <RouteMap legs={[]} now={0} junctions={[]} height={200} pins={pins.map((p) => ({ ...p, color: '#1667F2' }))} />}
        {hotels.length ? (
          <div className="stay-grid">{hotels.map((h, i) => <HotelCard key={`${h.name}-${i}`} h={h} n={onMap.has(String(i + 1)) ? i + 1 : undefined} t={t} lang={lang} />)}</div>
        ) : s.hotelsPending
          ? <p className="quiet small" role="status">{!slow && <span className="spin" aria-hidden="true" />}{slow ? t.hotelsSlow : t.hotelsWait}</p>
          : <p className="muted small">{s.lookupFailed ? t.hotelsFailed : attribution === 'google' ? t.hotelsNoneGoogle : t.hotelsNone}</p>}
        {hotels.length > 0 && <p className="attrib small">{attribution === 'google' ? t.dataGoogle : t.dataOsm}</p>}
      </section>

      <p className="small muted">{t.stayRule}</p>
    </div>
  );
}

/** A room listing from the web: site icon (or a letter), title, site, price as the site shows it, snippet, one clear link. */
function WebCard({ r, t, lang }: { r: WebResult; t: Dict; lang: Lang }) {
  const [broken, setBroken] = useState(false);
  const av = letterAvatar(r.domain);
  const price = priceLine(r.price, lang);
  return (
    <article className="card slim webr">
      <div className="webr-head">
        {r.iconUrl && !broken
          ? <img className="site-ic" src={r.iconUrl} alt="" width={36} height={36} loading="lazy" referrerPolicy="no-referrer"
              onError={() => setBroken(true)} onLoad={(e) => { if (e.currentTarget.naturalWidth < 8) setBroken(true); }} />
          : <span className="site-ic letter" style={{ background: av.color }} aria-hidden="true">{av.letter}</span>}
        <div className="webr-t"><b>{r.title}</b><span className="small muted">{r.domain}</span></div>
      </div>
      {price
        ? <p className="webr-price"><b>{tripScreenText(lang).approx} {price}</b><small className="muted">{t.priceAsShown}</small></p>
        : <p className="webr-price none small">{t.seePrice}</p>}
      {r.snippet && <p className="webr-snip small">{r.snippet}</p>}
      <a className="btn secondary webr-go" href={r.url} {...NEW_TAB}>{t.openBook}<Icon name="external" size={15} /></a>
    </article>
  );
}

/** A hotel near the station: rating, distance and walk, open now, then Call, Directions and Book. `n`: its pin on the map. */
function HotelCard({ h, n, t, lang }: { h: Hotel; n?: number; t: Dict; lang: Lang }) {
  const l = hotelLinks(h);
  const walk = h.walkMin ?? (Number.isFinite(h.distM) ? Math.max(2, Math.round(h.distM! / 75)) : undefined);
  return (
    <article className="card slim hotel">
      <div className="hotel-head">
        {n !== undefined && <span className="leg-n" aria-hidden="true">{n}</span>}
        <div className="hotel-t">
          <b>{h.name}</b>
          <div className="hotel-meta small">
            {typeof h.rating === 'number' && h.rating > 0 && (
              <span className="rating"><Icon name="star" size={13} fill />{h.rating.toFixed(1)}{h.ratingCount ? <span className="muted"> ({t.ratings(h.ratingCount)})</span> : null}</span>
            )}
            {Number.isFinite(h.distM) && <span>{distText(h.distM!, lang)}{walk ? ` · ${t.walkMins(walk)}` : ''}</span>}
            {h.openNow === true && <span className="open">{t.openNow}</span>}
            {h.openNow === false && <span className="closed">{t.closedNow}</span>}
          </div>
        </div>
      </div>
      <p className="hotel-price small">{priceLevelText(h.priceLevel, lang) ?? <span className="muted">{tripScreenText(lang).seeSitePrice}</span>}</p>
      <div className="hotel-actions">
        {l.call && <a className="btn secondary" href={l.call}><Icon name="phone" size={15} />{t.call}</a>}
        {l.directions && <a className="btn secondary" href={l.directions} {...NEW_TAB}><Icon name="navigation" size={15} />{t.directions}</a>}
        {l.book && <a className="btn primary" href={l.book} {...NEW_TAB}>{t.bookHotel}<Icon name="external" size={14} /></a>}
      </div>
      {/* the same hotel tonight on MakeMyTrip, small under the row so three buttons still fit a 360 px phone */}
      {l.mmt && l.mmt !== l.book && <a className="alt-book small" href={l.mmt} {...NEW_TAB}>{t.orMmt}<Icon name="external" size={12} /></a>}
    </article>
  );
}

/**
 * The station retiring room card (inside the station, booked with a PNR) with "Book a room": the Stay tab's first card,
 * and a copy under the Travel options tab row. Retiring rooms have no price feed: the price shows when booking.
 */
export function RetiringCard({ stay, atName, t, lang, night }: { stay: Stay | undefined; atName?: string; t: Dict; lang: Lang; night?: number }) {
  const x = tripScreenText(lang);
  const links = stationLinks(stay, atName || '', night ?? stay?.night ?? Date.now());
  return (
    <section className="card slim accent retiring-card">
      <a className="btn-card" href={stay?.retiringRoomUrl ?? 'https://www.irctctourism.com/retiringroom'} {...NEW_TAB}>
        <span className="row"><b>{t.retiring}</b><Icon name="external" size={16} /></span><span className="small muted">{t.retiringSub}</span>
      </a>
      <p className="small muted rr-price">{x.priceOnBooking}</p>
      <div className="rr-actions">
        <a className="btn primary" href={links.bookingUrl} {...NEW_TAB}><Icon name="bed" size={15} />{x.bookRoom}<Icon name="external" size={14} /></a>
        <a className="btn secondary" href={links.mmtUrl} {...NEW_TAB}>MakeMyTrip<Icon name="external" size={14} /></a>
      </div>
    </section>
  );
}
