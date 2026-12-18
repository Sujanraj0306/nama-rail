# End-to-end: real UI in a phone-sized browser against the local server. Exit 1 on failure.
import os, re, sys
from playwright.sync_api import sync_playwright
BASE = os.environ.get('BASE', 'http://localhost:3001'); OUT = os.environ.get('SHOTS', 'e2e/shots')
errs = []
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, geolocation={'latitude': 27.3, 'longitude': 79.1}, permissions=['geolocation'])
    p = ctx.new_page()
    p.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    def step(name, fn):
        try: fn(); print('PASS', name)
        except Exception as e: print('FAIL', name, str(e).split('\n')[0]); errs.append(name)
    def lvl(): return p.locator('.level h1').first.inner_text()
    step('home loads', lambda: (p.goto(BASE), p.get_by_text('Paste your ticket').wait_for(), shot('01-home')))
    step('bad PNR shows a clear error', lambda: (p.fill('textarea', 'hello'), p.get_by_role('button', name='Watch my trip').click(), p.locator('.error').wait_for()))
    step('demo trip starts green', lambda: (p.get_by_role('button', name=re.compile('demo trip')).click(), p.locator('.level h1').wait_for(), p.wait_for_timeout(800), shot('02-status-green')))
    step('level worsens during the fog night', lambda: (p.wait_for_function("() => /At risk|Missed/.test(document.querySelector('.level h1')?.textContent ?? '')", timeout=120000), shot('03-status-worse')))
    step('alerts history listed', lambda: p.wait_for_function("() => /Alerts \\(\\d+\\)/.test(document.body.innerText)", timeout=60000))
    step('recovery: trains with fares', lambda: (p.get_by_role('button', name=re.compile('See my options')).click(), p.locator('.fare').first.wait_for(), shot('04-recovery-trains')))
    step('recovery: stay tab', lambda: (p.get_by_role('button', name=re.compile('Stay the night')).click(), p.get_by_text('Station retiring room').wait_for(), shot('05-recovery-stay')))
    step('recovery: refund countdown', lambda: (p.get_by_role('button', name=re.compile('money back')).click(), p.locator('.countdown').wait_for(), shot('06-recovery-refund')))
    step('Hindi switch', lambda: (p.get_by_role('button', name='हिंदी').click(), p.get_by_text('पैसे वापस पाएँ').first.wait_for(), p.get_by_role('button', name='English').click()))
    def offline():
        p.get_by_role('button', name=re.compile('Back')).click(); p.locator('.level h1').wait_for(); p.wait_for_timeout(1500)
        ctx.set_offline(True); p.wait_for_timeout(7000)
        p.get_by_text(re.compile('No network')).wait_for(timeout=20000); shot('07-offline'); ctx.set_offline(False)
    step('offline keeps estimating', offline)
    def family():
        tok = re.search(r'/t/([A-Za-z0-9]+)', p.url).group(1); p.goto(f'{BASE}/f/{tok}'); p.get_by_text(re.compile('view only')).wait_for()
        if p.get_by_role('button', name=re.compile('See my options')).count(): raise Exception('actions shown')
        shot('08-family')
    step('family view is read-only', family)
    import account_steps; account_steps.run(p, ctx, BASE, step, shot)  # web-account unit: privacy, station banner, sign-in
    b.close()
real = [e for e in errs if not re.search(r'maplibre|tiles|Failed to fetch|NetworkError|AJAXError|openfreemap', e, re.I)]
print(f'\n{len(real)} failure(s): {real}' if real else '\nE2E passed'); sys.exit(1 if real else 0)
