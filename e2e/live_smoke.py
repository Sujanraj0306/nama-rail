# Live check against the deployed app (default https://namarail.app). Safe for production: it makes demo trips and one
# real search only. It never signs in (that would send real Cognito emails), never posts to webhooks and never fakes GPS.
# Run: BASE=https://namarail.app <python> e2e/live_smoke.py
import os, re, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'https://namarail.app').rstrip('/')
OUT = os.environ.get('SHOTS', 'e2e/shots-live'); os.makedirs(OUT, exist_ok=True)
fails, errs = [], []

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    p = ctx.new_page()
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'tiles.openfreemap' not in m.text else None)
    def step(name, fn):
        try: fn(); print('PASS', name)
        except Exception as e: fails.append(name); print('FAIL', name, str(e).splitlines()[0][:200])
    def shot(n): p.screenshot(path=f'{OUT}/{n}.png')
    def no_sideways(where):
        if p.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'): raise Exception(f'sideways scroll on {where}')

    def home():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for(timeout=20000)
        p.get_by_text('Add your ticket').first.wait_for()
        p.locator('input[name=from]').wait_for(); no_sideways('home'); shot('01-home')
        if not p.evaluate("location.protocol === 'https:'"): raise Exception('not https')
    step('home loads over https: Add your ticket, search open', home)

    def sw():
        # registration happens just after load: wait for it (up to 15 s)
        p.wait_for_function("async () => !!(await navigator.serviceWorker.getRegistration())", timeout=15000, polling=500)
    step('the update worker registers on the new address', sw)

    def demo():
        p.locator('.demo-link').click(); p.locator('.level h1').wait_for(timeout=20000)
        if 'Sample' not in p.content() and 'SAMPLE' not in p.content(): raise Exception('demo not labelled as sample')
        p.wait_for_timeout(1000); shot('02-demo-overview'); no_sideways('trip overview')
    step('demo trip opens, labelled as sample', demo)

    def worse():
        p.wait_for_function("() => /Tight|At risk|Missed/.test(document.querySelector('.level h1')?.textContent ?? '')", timeout=150000)
        shot('03-demo-worse')
    step('the fog night makes the change worse', worse)

    def tabs():
        for name in ['Map', 'Travel options', 'Tickets & more', 'Overview']:
            p.get_by_role('tab', name=re.compile(name)).click(); p.wait_for_timeout(1200); no_sideways(name); shot('04-tab-' + re.sub(r'\W+', '-', name.lower()))
        p.locator('.trip-map').wait_for()
        p.locator('.route-wx').wait_for(timeout=20000)
    step('trip tabs: Overview, Map, Travel options, Tickets & more', tabs)

    def options():
        p.get_by_role('tab', name=re.compile('Travel options')).click()
        p.get_by_role('button', name=re.compile('Stay the night')).click()
        p.get_by_text('Station retiring room').first.wait_for(timeout=30000); shot('05-stay')
    step('Travel options: stay with the station retiring room', options)

    def hindi():
        p.get_by_role('button', name='हिंदी').click(); p.wait_for_timeout(800); shot('06-hindi')
        p.get_by_role('button', name='English').click()
    step('Hindi switch', hindi)

    def family():
        url = p.evaluate("(() => { const a = [...document.querySelectorAll('a')].find((x) => /\\/f\\//.test(x.href)); return a ? a.href : '' })()")
        tok = re.search(r'/t/([A-Za-z0-9]+)', p.url).group(1)
        d = p.request.get(f'{BASE}/api/trips/{tok}').json(); v = d.get('view', d)
        fam = v.get('family') if not url else url.split('/f/')[1]
        if not fam: raise Exception('trip has no family link')
        q = ctx.new_page(); q.goto(f'{BASE}/f/{fam}'); q.locator('.level h1').wait_for(timeout=20000)
        if q.get_by_role('button', name=re.compile('Delete trip')).count(): raise Exception('family view can delete')
        q.close()
    step('family link is read-only', family)

    def search():
        p.goto(BASE); p.locator('input[name=from]').wait_for()
        for name, text, code in (('from', 'MAS', 'MAS'), ('to', 'SBC', 'SBC')):
            p.fill(f'input[name={name}]', text); p.get_by_role('option', name=re.compile(code)).first.click()
        p.get_by_role('button', name='Search trains', exact=True).click()
        p.locator('.results').wait_for(timeout=60000); p.locator('.results .opt').first.wait_for(timeout=30000)
        if p.get_by_text('Live train search is unavailable right now').count(): raise Exception('live search unavailable on the live app')
        shot('07-search'); no_sideways('search')
        p.get_by_role('button', name='Clear search').click(); p.locator('.results').wait_for(state='detached', timeout=5000)
        p.wait_for_function("() => !document.querySelector('input[name=from]').value", timeout=5000)
    step('real search Chennai -> Bengaluru shows live trains; Clear search closes them', search)

    def trips():
        p.get_by_role('link', name='My trips').first.click(); p.locator('.trip').first.wait_for(timeout=20000); shot('08-my-trips')
    step('My trips lists the demo trip', trips)

    def pages():
        for path, text in (('/privacy', 'Privacy'), ('/alerts', 'notifications'), ('/account', 'Account')):
            p.goto(BASE + path); p.get_by_text(re.compile(text, re.I)).first.wait_for(timeout=15000); no_sideways(path)
    step('Privacy, Alerts and Account pages', pages)

    def www_and_old():
        for host in ('https://www.namarail.app', 'https://lu58qruhgf.execute-api.ap-southeast-2.amazonaws.com'):
            r = p.request.get(host + '/api/health')
            if not r.ok or not r.json().get('ok'): raise Exception(f'{host} not healthy')
            q = ctx.new_page(); q.goto(host); q.locator('input[name=pnr]').wait_for(timeout=20000); q.close()
    step('www.namarail.app and the old execute-api address both work', www_and_old)

    real = [e for e in errs if not re.search(r'favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_ABORTED|tiles', e)]
    if real: fails.append('console errors'); print('FAIL console errors:', real[:5])
    else: print('PASS no page errors')
    b.close()

print(f"\n{'Live check passed' if not fails else str(len(fails)) + ' failure(s): ' + str(fails)}")
sys.exit(1 if fails else 0)
