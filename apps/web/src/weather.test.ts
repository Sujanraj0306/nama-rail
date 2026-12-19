import { describe, expect, it } from 'vitest';
import type { LegView, WeatherView } from './api';
import { dict } from './i18n';
import { officialShown, trainFacts, weatherCard, weatherShown, wxIcon, wxText } from './weather';

const item = (p: Partial<WeatherView['items'][number]> = {}): WeatherView['items'][number] => ({ legId: 'L1', kind: 'fog', level: 'warning', place: 'Kanpur Central', at: 1, text: 'Dense fog forecast near Kanpur Central around 4 AM.', textHi: 'Kanpur Central के पास सुबह 4 बजे के आसपास घने कोहरे का अनुमान।', ...p });
const view = (p: Partial<WeatherView> = {}): WeatherView => ({ level: 'warning', items: [item()], checkedAt: 1, credit: 'Weather data by Open-Meteo.com', ...p });

describe('weather watch card', () => {
  it('shows only a watch or a warning with at least one line', () => {
    expect(weatherShown(undefined)).toBeNull();
    expect(weatherShown(view({ level: 'none', items: [] }))).toBeNull();
    expect(weatherShown(view({ items: [] }))).toBeNull();
    expect(weatherShown(view({ items: [item({ text: '' })] }))).toBeNull();
    expect(weatherShown({ level: 'odd' } as any)).toBeNull(); // an unknown shape from another server
    expect(weatherShown(view())?.items).toHaveLength(1);
    expect(weatherShown(view({ level: 'watch', sample: true }))?.sample).toBe(true);
  });
  it('a saved view (offline) drops hazards more than an hour past and shows the worst one left', () => {
    const H = 3_600_000, four = 1797633000 * 1000;
    const w = view({ items: [item({ at: four }), item({ kind: 'rain', level: 'watch', at: four + 3 * H })] });
    expect(weatherShown(w, four + 30 * 60_000)?.items).toHaveLength(2);
    const later = weatherShown(w, four + 2 * H)!;
    expect(later.items.map((i) => i.kind)).toEqual(['rain']);
    expect(later.level).toBe('watch');
    expect(weatherShown(w, four + 5 * H)).toBeNull(); // 9 AM, still offline: nothing current to show
    expect(weatherShown(w)?.items).toHaveLength(2); // no clock given: as the server sent it
  });
  it('the line in the chosen language, the icon of the worst hazard', () => {
    expect(wxText(item(), 'hi')).toContain('घने कोहरे');
    expect(wxText(item({ textHi: '' }), 'hi')).toBe('Dense fog forecast near Kanpur Central around 4 AM.');
    expect(wxText(item(), 'en')).toBe('Dense fog forecast near Kanpur Central around 4 AM.');
    expect(wxIcon(view({ items: [item({ kind: 'storm' }), item()] }))).toBe('storm');
  });
  it('every string in English and Hindi, worded as a risk', () => {
    for (const l of ['en', 'hi'] as const) {
      const t = dict(l);
      expect(t.wxTitle && t.wxRisk && t.wxCredit && t.wxSample && t.wxCreditSample && t.wxLevel.watch && t.wxLevel.warning).toBeTruthy();
      expect(t.wxChecked('4:10 am')).toContain('4:10 am');
    }
    expect(dict('en').wxRisk).toMatch(/^A risk, not a certain delay\./);
    expect(dict('en').wxCredit).toBe('Weather data by Open-Meteo.com');
  });
});

describe('landslide / flood watch, official warnings, train facts (Group 5b)', () => {
  const H = 3_600_000, four = 1797633000 * 1000;
  const official = (p: Partial<NonNullable<WeatherView['official']>[number]> = {}) => ({ event: 'Dense Fog', text: 'Dense Fog is possible to occur at isolated places over Haridwar.', lang: 'en', source: 'Uttarakhand SDMA', sourceUrl: 'https://sachet.ndma.gov.in/', place: 'Haridwar Jn', until: four + 2 * H, ...p });
  it('landslide and flood have their own icons', () => {
    expect(wxIcon(view({ items: [item({ kind: 'landslide' })] }))).toBe('landslide');
    expect(wxIcon(view({ items: [item({ kind: 'flood' })] }))).toBe('flood');
  });
  it('an official warning alone shows the card (level none), until it ends by the trip clock; an older server sends none', () => {
    const w = view({ level: 'none', items: [], official: [official()] });
    expect(weatherShown(w, four)).toMatchObject({ level: 'none', items: [], official: [{ source: 'Uttarakhand SDMA' }] });
    expect(weatherShown(w, four + 3 * H)).toBeNull();
    expect(officialShown(view(), four)).toEqual([]);
    expect(officialShown(view({ official: [official({ text: '' })] }), four)).toEqual([]);
    // with forecast items too: both, level from the items only
    expect(weatherShown(view({ items: [item({ at: four })], official: [official()] }), four)).toMatchObject({ level: 'warning', official: [{ event: 'Dense Fog' }] });
  });
  it('train facts: one per leg with a known kind, in the order of the legs', () => {
    const leg = (id: string, trainFact?: any): LegView => ({ id, trainNo: '1' + id, from: 'A', to: 'B', schedDep: 0, schedArr: 1, trainFact });
    const f = { kind: 'diverted', text: 'Train 1L2 is diverted.', textHi: 'रास्ता बदला', at: four, source: 'live' };
    expect(trainFacts([leg('L1'), leg('L2', f), leg('L3', { ...f, kind: 'odd' })])).toEqual([{ ...f, legId: 'L2', trainNo: '1L2' }]);
    expect(trainFacts(undefined)).toEqual([]);
  });
  it('every new string in English and Hindi', () => {
    for (const l of ['en', 'hi'] as const) {
      const t = dict(l);
      expect(t.wxOfficial && t.factTitle.cancelled && t.factTitle.diverted && t.factTitle.rescheduled).toBeTruthy();
      expect(t.wxOfficialSource('Uttarakhand SDMA')).toContain('NDMA SACHET, Uttarakhand SDMA');
      expect(t.wxOfficialUntil('Haridwar', '9:07 am')).toContain('Haridwar');
      expect(t.factFeed('Diverted')).toContain('Diverted');
      expect(t.factSource('9:07 am')).toContain('9:07 am');
    }
  });
});

describe('weather watch card on every real trip', () => {
  const H = 3_600_000, now = 1797633000 * 1000;
  it('a hazard as before; a checked route with no hazard says clear with its time; not checked yet says when', () => {
    expect(weatherCard(view({ items: [item({ at: now + H })] }), now, {})?.mode).toBe('hazard');
    expect(weatherCard(view({ level: 'none', items: [], checkedAt: now - H }), now, {})).toEqual({ mode: 'clear', checkedAt: now - H });
    // a hazard more than an hour past: clear, with the time of the check
    expect(weatherCard(view({ items: [item({ at: now - 2 * H })], checkedAt: now - 3 * H }), now, {})).toEqual({ mode: 'clear', checkedAt: now - 3 * H });
    expect(weatherCard(undefined, now, { firstDep: now + 28 * H, lastArr: now + 30 * H })).toEqual({ mode: 'pending', soon: false });
    expect(weatherCard(undefined, now, { firstDep: now + 10 * H, lastArr: now + 12 * H })).toEqual({ mode: 'pending', soon: true });
    expect(dict('en').wxClear('2:15 pm')).toBe('No weather risk on your route · checked 2:15 pm');
    expect(dict('hi').wxClear('2:15 pm')).toContain('2:15 pm');
  });
  it('nothing on a finished trip before any check, on the demo outside its sample, or for an unknown shape', () => {
    expect(weatherCard(undefined, now, { lastArr: now - H })).toBeNull();
    // a clear check on a finished trip: no card (the server may still send the last check)
    expect(weatherCard(view({ level: 'none', items: [], checkedAt: now - 5 * H }), now, { lastArr: now - H })).toBeNull();
    expect(weatherCard(undefined, now, { demo: true })).toBeNull();
    expect(weatherCard(view({ level: 'none', items: [], sample: true }), now, {})).toBeNull();
    expect(weatherCard({ level: 'odd' } as any, now, {})).toBeNull();
  });
});
