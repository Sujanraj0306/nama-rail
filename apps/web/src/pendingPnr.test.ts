import { describe, expect, it } from 'vitest';
import { clearPnr, keepPnr, keptPnr, maskPnr, offersTrainNo, pnrForMask, pnrFromError } from './pendingPnr';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe('PNR kept on the phone for the Train no. tab', () => {
  it('finds the PNR the masked one names in the pasted text', () => {
    expect(pnrForMask('PNR:4512345629,TRN:12676', '••••29')).toBe('4512345629');
    expect(pnrForMask('4512345629 and 4598765432', '••••32')).toBe('4598765432');
    expect(pnrForMask('4512345629', undefined)).toBe('4512345629');
    expect(pnrForMask('4512345629 4598765429', '••••29')).toBeUndefined(); // two match: keep none rather than the wrong one
    expect(pnrForMask('call 98765432101', '••••01')).toBeUndefined(); // 11 digits is not a PNR
  });
  it('keeps it for a day, then forgets; clear removes it', () => {
    const s = mem();
    keepPnr('4512345629', 1000, s);
    expect(keptPnr(2000, s)).toBe('4512345629');
    expect(keptPnr(1000 + 25 * 3_600_000, s)).toBeUndefined();
    clearPnr(s);
    expect(keptPnr(2000, s)).toBeUndefined();
    keepPnr('12345', 1000, s);
    expect(keptPnr(2000, s)).toBeUndefined();
  });
  it('mask and the codes that offer the button', () => {
    expect(maskPnr('4512345629')).toBe('••••29');
    expect([offersTrainNo('pnr-pending'), offersTrainNo('pnr-not-found'), offersTrainNo('no-pnr')]).toEqual([true, true, false]);
  });
  it('a picture or PDF: the full PNR the server sent back (params.keep), only when it is 10 digits', () => {
    expect(pnrFromError({ pnr: '••••29', keep: '4512345629' })).toBe('4512345629');
    expect(pnrFromError({ pnr: '••••29' })).toBeUndefined();
    expect(pnrFromError({ keep: '12345' })).toBeUndefined();
    expect(pnrFromError(undefined)).toBeUndefined();
  });
});
