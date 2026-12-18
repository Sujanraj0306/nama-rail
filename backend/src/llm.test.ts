import { afterAll, describe, expect, it } from 'vitest';
import type { ConnectionResult } from '@nama/engine';

process.env.LLM_PROVIDER = 'anthropic';
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
const sentBodies: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (_url: string, init: any) => {
  const body = JSON.parse(init.body);
  sentBodies.push(body);
  return { ok: true, json: async () => ({ content: [{ text: body.system.includes('Hindi') ? 'हिंदी में जवाब।' : 'An answer.' }] }) };
}) as any;
const { planFacts, summarise } = await import('./llm');
afterAll(() => { globalThis.fetch = realFetch; });

const M = 60_000;
const T = Date.UTC(2026, 11, 24, 2, 0); // 7:30 AM IST
const conn = (p: Partial<ConnectionResult>): ConnectionResult => ({
  index: 0, at: 'LKO', level: 'orange', marginMin: 14, expectedArr: T, expectedDep: T + 44 * M, projectedDelayMin: 46, nextDelayMin: 0,
  uncertain: false, dataAgeMin: 0, reason: '', dependsOnPlanB: false, alertLevel: 'orange', decideBy: T - 60 * M, ...p,
});
const rec = { onward: [{ trainName: 'Sample Express', dep: T + 230 * M }], stay: { hotels: [1, 2] } };
const ctx = { from: { trainNo: 'DEMO1', trainName: 'Demo Express' }, next: { trainNo: 'DEMO2', trainName: 'Demo Mail' }, stationName: 'Lucknow' };

describe('plan B facts', () => {
  it('match the status card: the level in words, both trains by name, time to change and needed, digits', () => {
    const f = planFacts(conn({}), rec, ctx);
    expect(f).toContain('Status: At risk: you may still make this change');
    expect(f).toContain('Your train now: Demo Express (DEMO1), expected at Lucknow at 7:30 AM, about 46 min late.');
    expect(f).toContain('Your connecting train: Demo Mail (DEMO2), leaves Lucknow at 8:14 AM.');
    expect(f).toContain('Time to change: 44 min; about 30 min needed.');
    expect(f).toContain('Decide by: 6:30 AM.');
    expect(f).toContain('If you miss it, the next train onward from Lucknow: Sample Express at 11:20 AM.');
    expect(f).not.toMatch(/Level: orange|Margin/);
  });
  it('a tight change names no fallback train; a missed one says Missed; arriving after it left is said plainly', () => {
    const amber = planFacts(conn({ level: 'amber', marginMin: 40, expectedDep: T + 70 * M, decideBy: undefined }), rec, ctx);
    expect(amber).toContain('Status: Tight');
    expect(amber).not.toContain('Sample Express');
    const red = planFacts(conn({ level: 'red', marginMin: -40, expectedDep: T - 10 * M }), rec, ctx);
    expect(red).toContain('Status: Missed');
    expect(red).toContain('You arrive 10 min after the connecting train leaves.');
  });
  it('asks in Hindi when the app is in Hindi, and caches each language apart', async () => {
    sentBodies.length = 0;
    expect(await summarise(conn({}), rec, { ...ctx, lang: 'hi' })).toBe('हिंदी में जवाब।');
    expect(await summarise(conn({}), rec, { ...ctx, lang: 'en' })).toBe('An answer.');
    expect(await summarise(conn({}), rec, { ...ctx, lang: 'hi' })).toBe('हिंदी में जवाब।'); // cached
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0].system).toMatch(/Hindi, in Devanagari/);
    expect(sentBodies[1].system).toMatch(/digits/);
    expect(sentBodies[1].system).not.toMatch(/Hindi/);
    expect(sentBodies[1].messages[0].content).toContain('Demo Mail (DEMO2)');
  });
});
