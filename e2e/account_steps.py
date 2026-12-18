# Web-account steps for e2e/flow.py (local mode): privacy page, station banner, WhatsApp sign-in, reload, sign out.
# The WhatsApp message is simulated with a webhook POST from the same number (local mode skips the Meta signature).
import json, random, re


def run(p, ctx, BASE, step, shot):
    # "Continue with WhatsApp" opens wa.me in a new tab: close those, the test sends the message itself
    ctx.on('page', lambda pg: pg.close())
    num = random.choice('6789') + ''.join(random.choice('0123456789') for _ in range(9))  # fresh number: 3 starts per 10 min
    masked = '••••••' + num[-4:]

    def privacy():
        p.goto(f'{BASE}/privacy')
        p.get_by_role('heading', name='Privacy', exact=True).wait_for()
        p.get_by_text('What we store, and why').wait_for()
        p.get_by_text('Until 30 days after the journey ends', exact=False).wait_for()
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

    def signin():
        p.goto(BASE)
        p.get_by_role('button', name='Menu').click(); p.wait_for_timeout(300); shot('11-menu-signed-out')
        p.get_by_role('button', name=re.compile('Sign in with WhatsApp')).click()
        p.get_by_label('Mobile number').fill('12345'); p.get_by_role('button', name='Continue with WhatsApp').click()
        p.get_by_text('Enter a 10-digit mobile number').wait_for()
        p.get_by_label('Mobile number').fill(num[:5] + ' ' + num[5:]); shot('12-login')
        with p.expect_response(lambda r: '/api/auth/start' in r.url) as ri:
            p.get_by_role('button', name='Continue with WhatsApp').click()
        wa = ri.value.json()['waText']
        p.get_by_text(re.compile('Waiting for your message')).wait_for(); p.get_by_text(wa).wait_for(); shot('13-login-waiting')
        msg = {'object': 'whatsapp_business_account', 'entry': [{'changes': [{'value': {'messages': [{'from': '91' + num, 'type': 'text', 'text': {'body': wa}}]}}]}]}
        r = p.request.post(f'{BASE}/api/whatsapp', data=json.dumps(msg), headers={'content-type': 'application/json'})
        if not r.ok: raise Exception(f'webhook {r.status}')
        d = p.get_by_role('dialog', name='Save Nama Rail on WhatsApp'); d.wait_for(timeout=15000)
        d.get_by_text("Get your trip status there when you can't open the app.").wait_for(); shot('14-onboarding')
        d.get_by_role('button', name='Skip').click(); d.wait_for(state='detached')
        p.get_by_role('button', name=re.compile('Menu')).click(); p.get_by_text(masked).wait_for(); p.wait_for_timeout(300); shot('15-menu-signed-in')
        p.keyboard.press('Escape')
    step('sign in with WhatsApp (simulated LOGIN message)', signin)

    def persists():
        p.reload(); p.locator('.menu-btn.in').wait_for(timeout=10000)
        p.get_by_role('button', name=re.compile('Menu')).click(); p.get_by_text(masked).wait_for()
        if p.get_by_role('dialog').count(): raise Exception('pop-up shown again after Skip')
    step('still signed in after reload', persists)

    def delete_ask():
        p.get_by_role('button', name='Delete my data').click(); p.get_by_text('Delete your account?').wait_for(); shot('16-delete-confirm')
        p.get_by_role('button', name='Cancel').click(); p.get_by_text(masked).wait_for()
    step('delete my data asks in the page first', delete_ask)

    def signout():
        p.get_by_role('button', name='Sign out').click(); p.get_by_role('button', name=re.compile('Sign in with WhatsApp')).wait_for()
        p.reload(); p.get_by_role('button', name='Menu').click(); p.get_by_role('button', name=re.compile('Sign in with WhatsApp')).wait_for()
    step('sign out', signout)
