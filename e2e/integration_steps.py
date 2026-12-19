# Cross-unit e2e steps (integration): a phone's own first trip shows the "Coming soon" card for WhatsApp (the demo never
# does), trips made while signed in come back in My trips from the account, and a real trip's options are honest (no sample
# trains). Runs in its own browser context, a second phone. Sign-in by emailed code, read from the local mailbox.
import json, random, re


def run(b, BASE, step, OUT, errs, TOMORROW):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, geolocation={'latitude': 26.8, 'longitude': 80.9}, permissions=['geolocation'])
    p = ctx.new_page()
    ctx.on('page', lambda pg: pg.close())  # wa.me tabs opened later (after this page exists)
    p.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    num = random.choice('6789') + ''.join(random.choice('0123456789') for _ in range(9))
    dialog = lambda: p.get_by_role('dialog', name=re.compile('WhatsApp updates'))
    s = {}

    def pick_station(name, text, code):
        p.fill(f'input[name={name}]', text)
        p.get_by_role('option', name=re.compile(code)).first.click()

    email = f'second.{num}@example.com'
    def email_signin():
        p.goto(f'{BASE}/login')
        p.get_by_label('Mobile number').fill(num); p.get_by_label('Email').fill(email)
        with p.expect_response(lambda r: '/api/auth/start' in r.url) as ri:
            p.get_by_role('button', name='Email me a code').click()
        if not ri.value.ok: raise Exception(f'auth start {ri.value.status}')
        p.get_by_role('heading', name='Check your email').wait_for()
        code = re.search(r'\b(\d{6})\b', p.request.get(f'{BASE}/api/dev/last-email', params={'to': email}).json()['text']).group(1)
        p.get_by_label('6-digit code').fill(code); p.get_by_role('button', name='Sign in', exact=True).click()
        p.locator('.tab-account.in').wait_for(timeout=15000)

    def signin():
        email_signin()
        p.wait_for_timeout(500)
        if p.get_by_role('dialog').count(): raise Exception('a pop-up after sign-in with nothing to move and WhatsApp off')
    step('second phone signs in with an emailed code', signin)

    def demo_no_popup():
        p.goto(BASE); p.locator('.demo-chip').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+$'), timeout=30000); p.locator('.level h1').first.wait_for()
        p.wait_for_timeout(2000)
        if dialog().count(): raise Exception('Coming soon card opened for the demo trip')
    step('signed in, the demo trip does not open the Coming soon card', demo_no_popup)

    def own_trip_popup():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for(); (p.locator('.search-open').count() and p.locator('.search-open').click()); p.locator('input[name=from]').wait_for()
        pick_station('from', 'LKO', 'LKO'); pick_station('to', 'DBG', 'DBG')
        p.fill('input[name=date]', TOMORROW)
        p.get_by_role('button', name='Search trains', exact=True).click()
        p.locator('.results').wait_for(timeout=30000)
        p.get_by_role('button', name=re.compile('from the 2016 timetable')).click()  # local mode: old results are folded away
        if not p.locator('.route').count():  # 3+ direct trains: routes with one change come on demand
            p.get_by_role('button', name='Show routes with one change').click()
            p.locator('.route').first.wait_for(timeout=30000)
        p.locator('.route').first.get_by_role('button', name='Track this trip').click()
        p.locator('.route').first.get_by_role('button', name='Track with 2016 times').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+$'), timeout=30000)
        s['token'] = re.search(r'/t/([A-Za-z0-9]+)', p.url).group(1)
        dialog().wait_for(timeout=15000); shot('30-popup-after-own-trip')
        dialog().get_by_role('button', name='OK').click(); dialog().wait_for(state='detached')
        if p.evaluate("() => localStorage.getItem('nama:wa-soon')") != '1': raise Exception('Coming soon card not remembered')
    step('tracking a searched route shows the Coming soon card once (nama:ticket-added)', own_trip_popup)

    def real_live():
        p.locator('.level h1').first.wait_for()
        if p.locator('.badge').filter(has_text=re.compile('sample|Demo', re.I)).count(): raise Exception('sample badge on a real trip')
        p.get_by_text(re.compile(r'Old timetable \(2016\)')).first.wait_for()  # honest source on each train
        shot('31-real-trip')
    step('real trip: no sample badge, schedule source shown', real_live)

    def real_recovery():
        p.goto(f'{BASE}/t/{s["token"]}/recovery?i=0')
        p.get_by_role('heading', name=re.compile('Your options at')).wait_for(timeout=30000)
        p.locator('.banner.note').filter(has_text=re.compile('not available|No trains|unavailable', re.I)).first.wait_for(timeout=30000)
        if p.locator('.pill').filter(has_text=re.compile('sample', re.I)).count(): raise Exception('sample train on a real trip')
        if p.locator('.badge').count(): raise Exception('demo badge on a real trip')
        shot('32-real-recovery')
    step('real trip options: an honest note, never sample trains', real_recovery)

    def account_trips():
        p.evaluate("() => localStorage.removeItem('nama:trips')")  # as if this phone had never seen the trips
        p.goto(f'{BASE}/trips'); p.get_by_role('heading', name='Your trips').wait_for()
        p.locator(f'.trip a[href="/t/{s["token"]}"]').first.wait_for(timeout=20000)
        if p.locator('.trip').count() < 2: raise Exception(f'expected the demo and the route, saw {p.locator(".trip").count()}')
        shot('33-account-trips')
    step('My trips lists the account trips (signed in, nothing saved on the phone)', account_trips)

    def signed_out_list():
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('button', name='Sign out').click()
        p.get_by_role('button', name='Sign in', exact=True).wait_for(); p.keyboard.press('Escape')
        p.get_by_role('link', name='My trips').click(); p.get_by_role('heading', name='Your trips').wait_for()  # sign-out is on the Account tab now
        p.wait_for_function(f"() => !document.querySelector('.trip a[href=\"/t/{s['token']}\"]')", timeout=15000)
    step('signed out, the account trips leave My trips', signed_out_list)

    def signout_clears_phone():
        # signing in copies the account's trips onto this phone; signing out takes them off again (shared phones)
        has = "tok => JSON.parse(localStorage.getItem('nama:trips') ?? '[]').some(t => t.token === tok)"
        if p.evaluate(has, s['token']): raise Exception('account trip already on the phone before signing in')
        email_signin()
        p.wait_for_function(has, arg=s['token'], timeout=15000)
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('button', name='Sign out').click()
        p.wait_for_function(f"() => !({has})('{s['token']}')", timeout=15000)
    step('signing out takes the account trips off this phone', signout_clears_phone)
    ctx.close()

    # a small Android phone: the header (logo, language) stays on one line in both languages; tabs at the bottom
    small = b.new_context(viewport={'width': 360, 'height': 740}, device_scale_factor=2)
    q = small.new_page(); q.on('pageerror', lambda e: errs.append(str(e)))
    def header_360():
        q.goto(BASE); q.locator('input[name=pnr]').wait_for()
        for lang in ('हिंदी', 'English'):
            h = q.evaluate("() => [...document.querySelectorAll('.logo, .navlink, .lang')].map((e) => Math.round(e.getBoundingClientRect().height))")
            w = q.evaluate('() => [document.documentElement.scrollWidth, window.innerWidth]')
            if max(h) > 40 or w[0] > w[1] + 1: raise Exception(f'header wraps or overflows at 360 px: heights {h}, width {w}')
            q.screenshot(path=f'{OUT}/34-header-360-{"en" if lang == "हिंदी" else "hi"}.png')
            q.get_by_role('button', name=lang).click(); q.wait_for_timeout(200)
        q.get_by_role('link', name='My trips').wait_for()  # icon only on small phones, still named for screen readers
    step('small phone (360 px): the header stays on one line in English and Hindi', header_360)
    small.close()
