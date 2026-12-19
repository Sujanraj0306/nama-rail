# Web-account steps for e2e/flow.py (local mode): privacy page, station banner, WhatsApp hidden (Coming soon), sign-in
# by emailed code (read from the local mailbox, GET /api/dev/last-email), reload, sign out.
import json, random, re


def run(p, ctx, BASE, step, shot):
    num = random.choice('6789') + ''.join(random.choice('0123456789') for _ in range(9))  # fresh number: 3 starts per 10 min
    masked = '••••••' + num[-4:]

    def privacy():
        p.goto(f'{BASE}/privacy')
        p.get_by_role('heading', name='Privacy', exact=True).wait_for()
        p.get_by_text('What we store, and why').wait_for()
        p.get_by_text('Until 30 days after the journey ends', exact=False).wait_for()
        p.get_by_text('WhatsApp updates are coming soon.', exact=False).first.wait_for()  # the WhatsApp section says so
        shot('09-privacy')
        p.get_by_role('button', name='हिंदी').click(); p.get_by_role('heading', name='प्राइवेसी', exact=True).wait_for()
        p.get_by_role('button', name='English').click()
    step('privacy page (en + hi) at /privacy', privacy)

    def banner():
        p.goto(BASE)
        p.get_by_role('button', name=re.compile('demo trip')).click(); p.locator('.level h1').wait_for()
        def add_arrival(route):
            r = route.fetch(); v = r.json()
            v['arrivals'] = [{'code': 'LKO', 'name': 'Lucknow', 'etaAt': v['now'] + 18 * 60000, 'minutesAway': 18, 'final': False}]
            route.fulfill(response=r, body=json.dumps(v))
        p.route(re.compile(r'/api/trips/[A-Za-z0-9]+$'), add_arrival)
        p.reload(); p.get_by_role('status').filter(has_text='Lucknow in about 18 min.').wait_for(timeout=15000)
        p.get_by_text('Get ready to get down.').wait_for(); shot('10-station-banner')
        p.unroute(re.compile(r'/api/trips/[A-Za-z0-9]+$'))
    step('station banner: "Lucknow in about 18 min"', banner)

    SOON = 'WhatsApp updates are coming soon.'

    def wa_hidden():
        # WhatsApp is off (local default, as on the live app until Meta verifies the business): no WhatsApp buttons,
        # the "Coming soon" card instead, on the sign-in screen and in the menu
        p.goto(BASE)
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('region', name='Account').get_by_text(SOON).wait_for(); p.wait_for_timeout(300); shot('11-menu-signed-out')
        if p.get_by_role('button', name=re.compile('WhatsApp')).count(): raise Exception('a WhatsApp button in the menu while WhatsApp is off')
        p.get_by_role('button', name='Sign in', exact=True).click()
        p.get_by_role('heading', name='Sign in').wait_for(); p.get_by_text(SOON).wait_for()
        p.get_by_role('button', name='Continue without signing in').wait_for()
        for name in ('Continue with WhatsApp', 'Save contact', 'Say hi on WhatsApp'):
            if p.get_by_role('button', name=name).count() or p.get_by_role('link', name=name).count(): raise Exception(f'"{name}" shown while WhatsApp is off')
        p.get_by_role('button', name='हिंदी').click(); p.get_by_text('WhatsApp अपडेट जल्द आ रहे हैं।').wait_for(); p.get_by_role('button', name='साइन इन किए बिना आगे बढ़ें').wait_for()
        p.get_by_role('button', name='English').click()
        shot('12a-login-coming-soon')
    step('WhatsApp off: no WhatsApp buttons, "Coming soon" card on sign-in and in the menu (en + hi)', wa_hidden)

    def wa_on():
        # the same screen with the switch on (GET /api/config waEnabled: true): "Continue with WhatsApp" is back, no card
        def on(route):
            r = route.fetch(); j = r.json(); j['waEnabled'] = True
            route.fulfill(response=r, body=json.dumps(j))
        p.route('**/api/config', on)
        p.goto(f'{BASE}/login'); p.get_by_role('button', name='Continue with WhatsApp').wait_for()
        if p.get_by_text(SOON).count(): raise Exception('Coming soon card shown while WhatsApp is on')
        p.unroute('**/api/config')
        p.goto(BASE); p.evaluate("() => localStorage.setItem('nama:wa', '0')")  # back to off for the next steps
    step('WhatsApp on (switch from /api/config): "Continue with WhatsApp" shows, no card', wa_on)

    def without():
        p.goto(f'{BASE}/login'); p.get_by_role('button', name='Continue without signing in').click()
        p.get_by_role('heading', name='Search trains').wait_for()
    step('"Continue without signing in" goes back to the app', without)

    email = f'e2e.{num}@example.com'
    def signin():
        p.goto(BASE)
        before = p.evaluate("() => JSON.parse(localStorage.getItem('nama:trips') ?? '[]').filter((t) => !t.demo && !t.fromAccount).map((t) => t.token)")
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('button', name='Sign in', exact=True).click()
        p.get_by_label('Mobile number').fill('12345'); p.get_by_label('Email').fill(email); p.get_by_role('button', name='Email me a code').click()
        p.get_by_text('Enter a 10-digit mobile number').wait_for()
        p.get_by_label('Mobile number').fill(num[:5] + ' ' + num[5:]); p.get_by_label('Email').fill('not-an-email'); p.get_by_role('button', name='Email me a code').click()
        p.get_by_text('Enter your email address, like name@gmail.com.').wait_for()
        p.get_by_label('Email').fill(email); shot('12-login')
        with p.expect_response(lambda r: '/api/auth/start' in r.url) as ri:
            p.get_by_role('button', name='Email me a code').click()
        if ri.value.json().get('via') != 'email': raise Exception('not an email sign-in')
        p.get_by_role('heading', name='Check your email').wait_for(); p.get_by_text(re.compile(r'e\*\*\*@example\.com')).wait_for(); shot('13-login-code')
        mail = p.request.get(f'{BASE}/api/dev/last-email', params={'to': email}).json()  # the local mailbox (local mode only)
        code = re.search(r'\b(\d{6})\b', mail['text']).group(1)
        wrong = '000000' if code != '000000' else '111111'
        p.get_by_label('6-digit code').fill(wrong); p.get_by_role('button', name='Sign in', exact=True).click()
        p.get_by_text('Wrong code. 3 tries left.').wait_for()
        p.get_by_label('6-digit code').fill(code); p.get_by_role('button', name='Sign in', exact=True).click()
        # this phone has trips of its own: the app asks before moving them into the account (never automatic)
        if before:
            d = p.get_by_role('dialog', name='Move the trips on this phone into your account?'); d.wait_for(timeout=15000); shot('14-move-trips')
            with p.expect_response(lambda r: '/api/me/claim' in r.url) as rc:
                d.get_by_role('button', name='Move', exact=True).click()
            if rc.value.json().get('claimed', 0) < 1: raise Exception('no trip moved')
            d.wait_for(state='detached', timeout=10000)
        p.locator('.tab-account.in').wait_for(timeout=15000)
        p.wait_for_timeout(500)
        if p.get_by_role('dialog').count(): raise Exception('a pop-up after sign-in while WhatsApp is off')
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_text(masked).wait_for(); p.get_by_text('e***@example.com').wait_for()
        p.get_by_role('region', name='Account').get_by_text(SOON).wait_for()
        if p.get_by_role('button', name='WhatsApp setup').count(): raise Exception('WhatsApp setup shown while WhatsApp is off')
        p.wait_for_timeout(300); shot('15-menu-signed-in')
        p.keyboard.press('Escape')
    step('sign in with mobile number + emailed code (local mailbox), Move this phone\'s trips', signin)

    def persists():
        p.reload(); p.locator('.tab-account.in').wait_for(timeout=10000)
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_text(masked).wait_for()
        if p.get_by_role('dialog').count(): raise Exception('pop-up shown again after Skip')
    step('still signed in after reload', persists)

    def delete_ask():
        p.get_by_role('button', name='Delete my data').click(); p.get_by_text('Delete your account?').wait_for(); shot('16-delete-confirm')
        p.get_by_role('button', name='Cancel').click(); p.get_by_text(masked).wait_for()
    step('delete my data asks in the page first', delete_ask)

    def signout():
        p.get_by_role('button', name='Sign out').click(); p.get_by_role('button', name='Sign in', exact=True).wait_for()
        p.reload(); p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('button', name='Sign in', exact=True).wait_for()
    step('sign out', signout)
