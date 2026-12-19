import { describe, expect, it } from 'vitest';
import type { Hotel, Stay } from './api';
import { impossibleChange, offerChanges } from './flow';
import { dict } from './i18n';
import { attributionOf, distText, domainOf, hotelLinks, letterAvatar, mapPins, mergeHotels, pickerLabel, priceLine, safeUrl, stationLinks, stayPending, webResults } from './stay';

const NIGHT = Date.UTC(2026, 11, 19, 16, 0); // 19 Dec 2026, 9:30 pm IST
const osm = (name: string, lat?: number, lon?: number): Hotel => ({ name, source: 'osm', lat, lon, distM: 300, walkMin: 4, bookingUrl: 'https://www.booking.com/searchresults.html?ss=x' });
const google = (name: string): Hotel => ({ name, source: 'google', rating: 4.2, ratingCount: 1234, distM: 650, walkMin: 9, mapsUrl: 'https://maps.google.com/?cid=1', directionsUrl: 'https://www.google.com/maps/dir/?api=1&destination=x', bookingUrl: 'https://www.booking.com/x', partnerId: null, commissionPct: null, bookUrl: null });

describe('price line of a room found online', () => {
  it('shows the rupee price the site showed, per night', () => {
    expect(priceLine({ amount: 684, text: 'Starting @ ₹684' })).toBe('from ₹684 / night');
    expect(priceLine({ amount: 1332, text: '₹1,332' })).toBe('from ₹1,332 / night');
    expect(priceLine({ amount: 12500, text: 'Rs. 12500' }, 'hi')).toBe('₹12,500 से / रात');
    // the server says whether the site gave it per night
    expect(priceLine({ amount: 684, text: 'from ₹684 (as shown on the site)', night: false })).toBe('from ₹684');
    expect(priceLine({ amount: 684, text: 'from ₹684 (as shown on the site)', night: false }, 'hi')).toBe('₹684 से');
    expect(priceLine({ amount: 999, text: 'from ₹999 / night (as shown on the site)', night: true })).toBe('from ₹999 / night');
  });
  it('no price, a zero, nonsense or another currency: "See price on site" instead', () => {
    expect(priceLine(undefined)).toBeNull();
    expect(priceLine({ amount: 0, text: '' })).toBeNull();
    expect(priceLine({ amount: Number.NaN, text: '₹' })).toBeNull();
    expect(priceLine({ amount: 250, text: 'R$ 250' })).toBeNull();
    expect(priceLine({ amount: 40, text: '$40' })).toBeNull();
    expect(priceLine({ amount: 5e7, text: '₹50000000' })).toBeNull();
  });
});

describe('site icon fallback', () => {
  it('a letter from the domain, the same colour every time', () => {
    expect(letterAvatar('www.oyorooms.com').letter).toBe('O');
    expect(letterAvatar('makemytrip.com').letter).toBe('M');
    expect(letterAvatar('m.goibibo.com').letter).toBe('G');
    expect(letterAvatar('').letter).toBe('?');
    expect(letterAvatar('booking.com').color).toBe(letterAvatar('booking.com').color);
    expect(letterAvatar('booking.com').color).toMatch(/^#[0-9A-F]{6}$/i);
  });
  it('the shown domain drops www and m', () => {
    expect(domainOf({ domain: 'www.makemytrip.com', url: '' })).toBe('makemytrip.com');
    expect(domainOf({ domain: '', url: 'https://m.goibibo.com/hotels' })).toBe('goibibo.com');
  });
});

describe('links from web results are safe', () => {
  it('only http(s) links, icons only over https', () => {
    expect(safeUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeUrl('data:text/html,hi')).toBeUndefined();
    expect(safeUrl('not a url')).toBeUndefined();
    expect(safeUrl('http://example.com/a')).toBe('http://example.com/a');
    expect(safeUrl('http://example.com/i.png', true)).toBeUndefined();
    const r = webResults({ pending: false, source: 'tavily', results: [
      { title: 'OYO near Chennai Central', url: 'https://www.oyorooms.com/x', domain: 'www.oyorooms.com', iconUrl: 'http://insecure/icon.png', snippet: 'Rooms from ₹684', price: { amount: 684, text: '₹684' } },
      { title: 'Bad', url: 'javascript:alert(1)', domain: 'evil', snippet: '' },
      { title: '', url: 'https://empty.example', domain: 'empty.example', snippet: '' },
    ] });
    expect(r.map((x) => x.title)).toEqual(['OYO near Chennai Central']);
    expect(r[0].domain).toBe('oyorooms.com');
    expect(r[0].iconUrl).toBeUndefined();
    expect(webResults(undefined)).toEqual([]);
  });
});

describe('which hotels go on our map', () => {
  it('OpenStreetMap hotels with a position only; never Google items (their terms)', () => {
    const pins = mapPins([osm('Hotel A', 13.08, 80.27), google('Hotel G'), osm('No position'), osm('Hotel B', 13.09, 80.28)]);
    expect(pins.map((p) => p.label)).toEqual(['1', '4']); // the number of the card in the list
    expect(pins[0]).toMatchObject({ lat: 13.08, lon: 80.27 });
    expect(mapPins([{ ...google('G with coords'), lat: 13, lon: 80 }])).toEqual([]);
    expect(mapPins(undefined)).toEqual([]);
  });
  it('the attribution follows the list', () => {
    expect(attributionOf({ attribution: 'google', hotels: [] })).toBe('google');
    expect(attributionOf({ hotels: [google('G')] })).toBe('google');
    expect(attributionOf({ hotels: [osm('A', 1, 2)] })).toBe('osm');
    expect(attributionOf(undefined)).toBe('osm');
  });
});

describe('hotel card links', () => {
  it('Call only with a real number, Directions walk from the station, Book the partner link when there is one', () => {
    const g = hotelLinks({ ...google('G'), phone: '+91 44 2819 1234' });
    expect(g.call).toBe('tel:+914428191234');
    expect(g.directions).toContain('google.com/maps/dir');
    expect(g.book).toBe('https://www.booking.com/x');
    expect(hotelLinks({ ...google('G'), bookUrl: 'https://partner.example/aff?id=1' }).book).toBe('https://partner.example/aff?id=1');
    const o = hotelLinks(osm('A', 13.08, 80.27)); // an older server: no directions link, built from the position
    expect(o.call).toBeUndefined();
    expect(o.directions).toBe('https://www.google.com/maps/dir/?api=1&destination=13.08%2C80.27&travelmode=walking');
    expect(hotelLinks({ name: 'X', phone: '12' }).call).toBeUndefined();
  });
  it('distance reads in metres, then kilometres', () => {
    expect(distText(437)).toBe('440 m');
    expect(distText(1260)).toBe('1.3 km');
    expect(distText(800, 'hi')).toBe('800 मी');
  });
});

describe('station buttons always work', () => {
  it("the server's links when it sends them", () => {
    const s: Stay = { googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=hotels+near+MAS', bookingUrl: 'https://www.booking.com/b', mmtUrl: 'https://www.makemytrip.com/m' };
    expect(stationLinks(s, 'MGR CHENNAI CTL', NIGHT)).toEqual({ googleMapsUrl: s.googleMapsUrl, bookingUrl: s.bookingUrl, mmtUrl: s.mmtUrl });
  });
  it('else built here from the station name, for tonight', () => {
    const l = stationLinks({}, 'MADURAI JN', NIGHT);
    expect(l.googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+Madurai+Junction+railway+station');
    expect(l.bookingUrl).toContain('ss=Madurai+Junction+railway+station');
    expect(l.bookingUrl).toContain('checkin=2026-12-19');
    expect(l.bookingUrl).toContain('checkout=2026-12-20');
    expect(l.mmtUrl).toContain('checkin=12192026');
    expect(stationLinks({ googleMapsUrl: 'javascript:alert(1)' }, 'X', NIGHT).googleMapsUrl).toContain('https://www.google.com/maps/search/');
  });
});

describe('asking again while hotels or rooms are looked up', () => {
  const base: Stay = { hotels: [], hotelsPending: true, night: NIGHT, web: { results: [], pending: true, source: 'tavily' } };
  it('pending while either list is on its way', () => {
    expect(stayPending(base)).toBe(true);
    expect(stayPending({ ...base, hotelsPending: false })).toBe(true);
    expect(stayPending({ ...base, hotelsPending: false, web: { results: [], pending: false, source: 'none' } })).toBe(false);
    expect(stayPending({ hotels: [], hotelsPending: false })).toBe(false); // an older server: no web search at all
    expect(stayPending(undefined)).toBe(false);
  });
  it('an answer is folded in; fields the server did not send stay as they were', () => {
    const m = mergeHotels(base, { hotels: [osm('A', 1, 2)], pending: false });
    expect(m.hotels?.length).toBe(1);
    expect(m.hotelsPending).toBe(false);
    expect(m.web?.pending).toBe(true); // an older hotels answer has no web part
    const w = mergeHotels(m, { hotels: [], pending: true, web: { results: [], pending: false, source: 'none' }, attribution: 'google' });
    expect(w.hotels?.length).toBe(1); // a pending answer with no list keeps the list we have
    expect(w.web?.source).toBe('none');
    expect(w.attribution).toBe('google');
  });
  it('polls never ask Google: a Google list already shown stays (with its attribution) while the rooms arrive', () => {
    const g: Stay = { hotels: [google('G1'), google('G2')], hotelsPending: false, attribution: 'google', night: NIGHT, web: { results: [], pending: true, source: 'none' } };
    const web = { results: [{ title: 'Rooms', url: 'https://www.oyorooms.com/x', domain: 'oyorooms.com', snippet: '' }], pending: false, source: 'tavily' as const };
    const m = mergeHotels(g, { hotels: [], pending: true, attribution: 'osm', web });
    expect(m.hotels?.map((h) => h.name)).toEqual(['G1', 'G2']);
    expect(m.attribution).toBe('google');
    expect(m.hotelsPending).toBe(false);
    expect(m.web?.results.length).toBe(1);
    expect(stayPending(m)).toBe(false);
  });
  it('a failed OpenStreetMap lookup is carried over, so the tab can say so', () => {
    expect(mergeHotels(base, { hotels: [], pending: false, lookupFailed: true }).lookupFailed).toBe(true);
    expect(mergeHotels({ ...base, lookupFailed: true }, { hotels: [osm('A', 1, 2)], pending: false }).lookupFailed).toBe(false);
  });
});

describe('station picker labels', () => {
  it('adds the city when the name does not say it', () => {
    expect(pickerLabel({ code: 'YPR', name: 'YESVANTPUR JN', city: 'Bengaluru' })).toEqual({ name: 'Yesvantpur JN', city: 'Bengaluru' });
    expect(pickerLabel({ code: 'SBC', name: 'KSR Bengaluru', city: 'Bengaluru' })).toEqual({ name: 'KSR Bengaluru' });
    expect(pickerLabel({ code: 'SBC', name: 'BANGALORE CITY JN', city: 'Bengaluru' })).toEqual({ name: 'Bangalore City JN', city: 'Bengaluru' });
    expect(pickerLabel({ code: 'DBG', name: 'DARBHANGA JN' })).toEqual({ name: 'Darbhanga JN' });
  });
});

describe('search across India', () => {
  const o = (runsOnDate = true) => ({ runsOnDate });
  it('offers one-change routes on demand when 3 or more direct trains run and few routes are shown', () => {
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [], meta: { changesSearched: false } }, false)).toBe(true);
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [] }, false)).toBe(true); // an older server sends no meta
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [], meta: { changesSearched: false } }, true)).toBe(false); // asked already
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [], meta: { changesSearched: true } }, false)).toBe(false);
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [], meta: { changesSearched: false, sameCity: 'Delhi' } }, false)).toBe(false); // NDLS -> NZM
    expect(offerChanges({ direct: [o(), o(), o(false)], oneChange: [], meta: { changesSearched: false } }, false)).toBe(false); // only 2 run that day
    expect(offerChanges({ direct: [o(), o(), o()], oneChange: [1, 2, 3], meta: { changesSearched: false } }, false)).toBe(false);
  });
  it('a change between two cities is never a level colour', () => {
    expect(impossibleChange({ impossible: true })).toBe(true);
    expect(impossibleChange({ transferMin: null })).toBe(true);
    expect(impossibleChange({ transferMin: 30 })).toBe(false);
    expect(impossibleChange({})).toBe(false);
  });
  it('every new string has Hindi too', () => {
    const en = dict('en'), hi = dict('hi');
    for (const k of ['gmapsHotels', 'roomsOnline', 'findingRooms', 'seePrice', 'priceAsShown', 'openBook', 'call', 'directions', 'bookHotel', 'dataGoogle', 'dataOsm', 'showChanges', 'diffCities'] as const) {
      expect(hi[k]).toBeTruthy();
      expect(hi[k]).not.toBe(en[k]);
    }
    expect(hi.diffCitiesWhy('मदुरै', 'बेंगलुरु')).toContain('अलग शहरों');
  });
});

import { priceLevelText, seatTone } from './stay';
describe('travel options: approx. prices and seat colours', () => {
  it('price level -> approx. rupee range per night, never exact; unknown -> null', () => {
    expect(priceLevelText(1)).toBe('approx. ₹800–1,500 / night');
    expect(priceLevelText(4)).toBe('approx. ₹6,000+ / night');
    expect(priceLevelText(2, 'hi')).toMatch(/^लगभग ₹1,500–3,000 \/ रात$/);
    expect(priceLevelText(undefined)).toBeNull();
    expect(priceLevelText(0)).toBeNull();
  });
  it('seats: available green, RAC/waitlist amber, regret/none red, else grey', () => {
    expect(seatTone('AVAILABLE-0045')).toBe('ok');
    expect(seatTone('Few left')).toBe('ok');
    expect(seatTone('RAC 12')).toBe('wait');
    expect(seatTone('GNWL 34/WL 20')).toBe('wait');
    expect(seatTone('Regret')).toBe('none');
    expect(seatTone('NOT AVAILABLE')).toBe('none');
    expect(seatTone(undefined)).toBe('unknown');
    expect(seatTone('Chart prepared')).toBe('unknown');
  });
});
