import { describe, expect, it } from 'vitest';
import { alarmDue } from './CallReminder';
import { callText } from './i18n-call';

const a = (code: string, minutesAway: number) => ({ code, name: code === 'LKO' ? 'Lucknow' : code, etaAt: 0, minutesAway, final: false });

describe('in-app station alarm', () => {
  it('rings once per station, 15 minutes or less before it, not after it is reached', () => {
    expect(alarmDue([a('LKO', 16)], [])).toBeUndefined();
    expect(alarmDue([a('LKO', 15)], [])?.code).toBe('LKO');
    expect(alarmDue([a('LKO', 3), a('DBG', 300)], [])?.code).toBe('LKO');
    expect(alarmDue([a('LKO', 0)], [])).toBeUndefined();
    expect(alarmDue([a('LKO', 12)], ['LKO:15'])).toBeUndefined(); // already rung on this phone
    expect(alarmDue([a('LKO', 12)], ['LKO:20', 'LKO:10'])?.code).toBe('LKO'); // the banner's own marks are separate
  });
  it('English and Hindi', () => {
    expect(callText('en').alarmIn('Lucknow')).toBe('Lucknow in 15 minutes');
    expect(callText('hi').alarmIn('Lucknow')).toBe('Lucknow 15 मिनट में');
    expect(callText('en').callLimited).toBe("Call reminders are in limited testing. You'll get the in-app alarm instead.");
  });
});
