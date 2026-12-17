// End-to-end: real UI in a phone-sized browser against the local server. Fails on any page error.
import { chromium } from 'playwright';
const BASE = process.env.BASE ?? 'http://localhost:3001';
const out = process.env.SHOTS ?? 'e2e/shots';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, geolocation: { latitude: 27.3, longitude: 79.1 }, permissions: ['geolocation'] });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const shot = (n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
const step = async (name, fn) => { try { await fn(); console.log('PASS', name); } catch (e) { console.log('FAIL', name, String(e).split('\n')[0]); errors.push(name); } };

await step('home loads', async () => { await p.goto(BASE); await p.getByText('Paste your ticket').waitFor(); await shot('01-home'); });
await step('bad PNR shows a clear error', async () => { await p.fill('textarea', 'hello'); await p.getByRole('button', { name: 'Watch my trip' }).click(); await p.locator('.error').waitFor(); });
await step('demo trip starts green', async () => { await p.getByRole('button', { name: /demo trip/ }).click(); await p.locator('.level h1').waitFor(); await p.waitForTimeout(800); await shot('02-status-green'); });
await step('level worsens during the fog night', async () => { await p.waitForFunction(() => /At risk|Missed|Tight/.test(document.querySelector('.level h1')?.textContent ?? ''), null, { timeout: 90_000 }); await shot('03-status-worse'); });
await step('alerts history listed', async () => { await p.waitForFunction(() => /Alerts \(\d+\)/.test(document.body.innerText), null, { timeout: 60_000 }); });
await step('recovery: trains with fares', async () => { await p.getByRole('button', { name: /See my options/ }).click(); await p.locator('.fare').first().waitFor(); await shot('04-recovery-trains'); });
await step('recovery: stay tab', async () => { await p.getByRole('button', { name: /Stay the night/ }).click(); await p.getByText('Station retiring room').waitFor(); await shot('05-recovery-stay'); });
await step('recovery: refund countdown', async () => { await p.getByRole('button', { name: /money back/ }).click(); await p.locator('.countdown').waitFor(); await shot('06-recovery-refund'); });
await step('Hindi switch', async () => { await p.getByRole('button', { name: 'हिंदी' }).click(); await p.getByText('पैसे वापस पाएँ').first().waitFor(); await p.getByRole('button', { name: 'English' }).click(); });
await step('offline keeps estimating', async () => {
  await p.getByRole('button', { name: /Back/ }).click(); await p.locator('.level h1').waitFor();
  await ctx.setOffline(true); await p.reload().catch(() => {}); await p.waitForTimeout(6000);
  await p.getByText(/No network/).waitFor({ timeout: 15000 }); await shot('07-offline');
  await ctx.setOffline(false);
});
await step('family view is read-only', async () => { const tok = p.url().split('/t/')[1]?.split(/[/?]/)[0]; await p.goto(`${BASE}/f/${tok}`); await p.getByText(/view only/).waitFor(); if (await p.getByRole('button', { name: /See my options/ }).count()) throw new Error('actions shown'); await shot('08-family'); });
await b.close();
const real = errors.filter((e) => !/maplibre|tiles|Failed to fetch|NetworkError|AJAXError/i.test(e));
console.log(real.length ? `\n${real.length} failure(s): ${real.join(' | ')}` : '\nE2E passed');
process.exit(real.length ? 1 : 0);
