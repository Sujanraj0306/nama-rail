import { describe, expect, it } from 'vitest';
import { dict } from './i18n';
import { gpsWhy } from './OfflinePanel';

const t = dict('en');
const s = (x: Partial<Parameters<typeof gpsWhy>[0]>) => ({ source: 'estimate' as const, gps: 'good' as const, offRoute: false, demo: false, ...x });

describe('why the panel is not using the GPS', () => {
  it('says weak, stale, off, off the route or waiting; nothing when GPS is used or on the demo', () => {
    expect(gpsWhy(s({ source: 'gps' }), undefined, t)).toBeNull();
    expect(gpsWhy(s({ gps: 'weak' }), undefined, t)).toBe(t.gpsWeak);
    expect(gpsWhy(s({ gps: 'stale' }), undefined, t)).toBe(t.gpsStale);
    expect(gpsWhy(s({ gps: 'none' }), 'denied', t)).toBe(t.gpsDenied);
    expect(gpsWhy(s({ offRoute: true }), undefined, t)).toBe(t.gpsOffRoute);
    expect(gpsWhy(s({ gps: 'none' }), undefined, t)).toBe(t.gpsNone);
    expect(gpsWhy(s({ gps: 'none', demo: true }), undefined, t)).toBeNull();
    expect(dict('hi').gpsWeak).not.toBe(t.gpsWeak); // Hindi has its own words
  });
});
