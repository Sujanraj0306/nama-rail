import { describe, expect, it } from 'vitest';
import { createWakeLock } from './wakeLock';

function fakes() {
  const doc = { visibilityState: 'visible', fns: [] as (() => void)[], addEventListener(_t: string, f: () => void) { this.fns.push(f); }, removeEventListener(_t: string, f: () => void) { this.fns = this.fns.filter((x) => x !== f); } };
  const held: { released: boolean; release(): Promise<void> }[] = [];
  const wakeLock = { async request() { const s = { released: false, onRelease: undefined as undefined | (() => void), async release() { s.released = true; s.onRelease?.(); }, addEventListener(_t: 'release', f: () => void) { s.onRelease = f; } }; held.push(s); return s; } };
  return { doc, held, wakeLock };
}

describe('screen wake lock while tracking', () => {
  it('takes the lock, lets it go when turned off', async () => {
    const f = fakes(); const seen: boolean[] = [];
    const w = createWakeLock({ wakeLock: f.wakeLock, doc: f.doc }, (a) => seen.push(a));
    expect(w.supported).toBe(true);
    await w.set(true);
    expect(f.held.length).toBe(1);
    expect(seen).toEqual([true]);
    await w.set(false);
    expect(f.held[0].released).toBe(true);
    expect(seen).toEqual([true, false]);
  });
  it('the browser drops it when the page is hidden; it comes back when visible again', async () => {
    const f = fakes(); const seen: boolean[] = [];
    const w = createWakeLock({ wakeLock: f.wakeLock, doc: f.doc }, (a) => seen.push(a));
    await w.set(true);
    f.doc.visibilityState = 'hidden'; await f.held[0].release(); // what the browser does on lock screen
    expect(seen).toEqual([true, false]);
    f.doc.visibilityState = 'visible'; f.doc.fns.forEach((x) => x());
    await new Promise((r) => setTimeout(r, 0));
    expect(f.held.length).toBe(2);
    expect(seen).toEqual([true, false, true]);
    w.dispose();
    expect(f.doc.fns.length).toBe(0);
  });
  it('not asked while hidden; no API means not supported', async () => {
    const f = fakes(); f.doc.visibilityState = 'hidden';
    const w = createWakeLock({ wakeLock: f.wakeLock, doc: f.doc }, () => {});
    await w.set(true);
    expect(f.held.length).toBe(0);
    expect(createWakeLock({ doc: f.doc }, () => {}).supported).toBe(false);
  });
});
