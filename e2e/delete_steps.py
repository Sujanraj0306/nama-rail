# Duplicate trips and Delete trip (tester report: the same trip added 3 times, and it would not delete). A third phone:
# the same train added twice is one trip with a note; Delete trip removes it for good, signed out and signed in.
import random, re


def run(b, BASE, step, OUT, errs, TOMORROW):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    p = ctx.new_page()
    p.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    num = random.choice('6789') + ''.join(random.choice('0123456789') for _ in range(9))
    email = f'third.{num}@example.com'
    s = {}

    def pick_station(name, text, code):
        p.fill(f'input[name={name}]', text)
        p.get_by_role('option', name=re.compile(code)).first.click()

    def close_popup():
        d = p.get_by_role('dialog', name=re.compile('WhatsApp updates'))
        try: d.wait_for(timeout=3000)
        except Exception: return
        d.get_by_role('button', name='OK').click(); d.wait_for(state='detached')

    def add_train(double=False):
        p.goto(BASE); (p.locator('input[name=trainNo]').count() or p.get_by_role('button', name='Train number', exact=True).click())
        p.fill('input[name=trainNo]', '19165'); p.fill('input[name=trainDate]', TOMORROW)
        pick_station('boardAt', 'lucknow', 'LKO'); pick_station('getOffAt', 'DBG', 'DBG')
        btn = p.get_by_role('button', name='Add this train')
        btn.dblclick() if double else btn.click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+'), timeout=30000)
        close_popup()
        return re.search(r'/t/([A-Za-z0-9]+)', p.url).group(1)

    def rows(token): return p.locator(f'.mytrips .trip a.trip-title[href="/t/{token}"]').count()
    def on_phone(token): return p.evaluate("tok => JSON.parse(localStorage.getItem('nama:trips') ?? '[]').some(t => t.token === tok)", token)

    def dup_signed_out():
        s['a'] = add_train(double=True)  # a double tap makes one trip
        p.get_by_role('button', name='That is my whole trip').click()
        again = add_train()
        if again != s['a']: raise Exception('the same train made a second trip')
        p.get_by_text('You already have this trip.').wait_for(timeout=10000)
        if p.get_by_text('Is this your whole trip?').count(): raise Exception('the "whole trip" step for a trip already there')
        shot('40-dup-note')
        p.goto(f'{BASE}/trips'); p.locator(f'a.trip-title[href="/t/{s["a"]}"]').first.wait_for(timeout=20000)
        if p.locator('.mytrips .trip').filter(has_text='19165').count() != 1: raise Exception('My trips lists the train more than once')
    step('the same train added twice (and a double tap) is one trip, with "You already have this trip."', dup_signed_out)

    def delete_signed_out():
        card = p.locator('.mytrips .trip').filter(has=p.locator(f'a.trip-title[href="/t/{s["a"]}"]')).first
        card.get_by_role('button', name='Delete trip').click()
        card.get_by_text('Delete this trip? This cannot be undone.').wait_for()
        shot('41-delete-confirm')
        card.get_by_role('button', name='Delete', exact=True).click()
        p.wait_for_function(f"() => !document.querySelector('a.trip-title[href=\"/t/{s['a']}\"]')", timeout=15000)
        p.reload(); p.get_by_role('heading', name='Your trips').wait_for(); p.wait_for_timeout(1500)
        if rows(s['a']) or on_phone(s['a']): raise Exception('the deleted trip came back after reload')
        if p.request.get(f'{BASE}/api/trips/{s["a"]}').status != 404: raise Exception('the trip is still on the server')
    step('Delete trip (signed out): confirm, gone at once and after reload', delete_signed_out)

    def email_signin():
        p.goto(f'{BASE}/login')
        p.get_by_label('Mobile number').fill(num); p.get_by_label('Email').fill(email)
        p.get_by_role('button', name='Email me a code').click()
        p.get_by_role('heading', name='Check your email').wait_for()
        code = re.search(r'\b(\d{6})\b', p.request.get(f'{BASE}/api/dev/last-email', params={'to': email}).json()['text']).group(1)
        p.get_by_label('6-digit code').fill(code); p.get_by_role('button', name='Sign in', exact=True).click()
        p.locator('.tab-account.in').wait_for(timeout=15000)

    def delete_signed_in():
        email_signin()
        t = add_train()
        p.get_by_role('button', name='That is my whole trip').click()
        if add_train() != t: raise Exception('signed in: the same train made a second trip')
        p.get_by_text('You already have this trip.').wait_for(timeout=10000)
        # from the trip page this time
        p.get_by_role('button', name='Delete trip').click()
        p.get_by_role('button', name='Delete', exact=True).click()
        p.wait_for_url(re.compile(r'/$'), timeout=15000)
        p.goto(f'{BASE}/trips'); p.get_by_role('heading', name='Your trips').wait_for(); p.wait_for_timeout(1500)
        if rows(t): raise Exception('the deleted trip is still in My trips')
        # sign out and in again: the account does not bring it back
        p.get_by_role('link', name='Account', exact=True).click(); p.get_by_role('button', name='Sign out').click()
        p.get_by_role('button', name='Sign in', exact=True).wait_for(); p.keyboard.press('Escape')
        email_signin()
        p.goto(f'{BASE}/trips'); p.get_by_role('heading', name='Your trips').wait_for(); p.wait_for_timeout(1500)
        if rows(t) or on_phone(t): raise Exception('the deleted trip came back after sign-in')
        shot('42-deleted-signed-in')
    step('Delete trip (signed in, trip page): gone after reload and after signing in again', delete_signed_in)
    ctx.close()
