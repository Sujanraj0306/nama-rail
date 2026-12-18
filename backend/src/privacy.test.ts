import { describe, expect, it } from 'vitest';
import { maskPhone, normalisePhone } from './privacy';

describe('normalisePhone', () => {
  it('turns Indian mobile numbers into +91 E.164', () => {
    for (const s of ['9876543210', '98765 43210', '98765-43210', '098765 43210', '919876543210', '+91 98765 43210', '+91-98765-43210', '0091 9876543210', '(+91) 98765 43210'])
      expect(normalisePhone(s), s).toBe('+919876543210');
  });
  it('keeps valid E.164 numbers from other countries', () => {
    expect(normalisePhone('+1 555 646 5795')).toBe('+15556465795');
    expect(normalisePhone('+44 7700 900123')).toBe('+447700900123');
    expect(normalisePhone('0044 7700 900123')).toBe('+447700900123');
  });
  it('rejects anything that is not a phone number', () => {
    for (const s of ['', 'abc', '12345', '5876543210', '+91 5876543210', '+91 98765 4321', '+0123456789', '+1234567890123456', '98765x43210', '15556465795', null, undefined, {}])
      expect(normalisePhone(s as any), String(s)).toBeNull();
  });
});

describe('maskPhone', () => {
  it('shows only the last 4 digits', () => {
    expect(maskPhone('+919876543210')).toBe('••••••3210');
    expect(maskPhone('+919876543210')).not.toContain('98765');
    expect(maskPhone('12')).toBe('••••');
    expect(maskPhone(undefined)).toBe('••••');
  });
});
