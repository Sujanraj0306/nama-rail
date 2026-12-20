# End-to-end: real UI in a phone-sized browser against the local server, then laptop screenshots. Exit 1 on failure.
import os, re, sys
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright
BASE = os.environ.get('BASE', 'http://localhost:3001'); OUT = os.environ.get('SHOTS', 'e2e/shots')
os.makedirs(OUT, exist_ok=True)
TOMORROW = (datetime.now(timezone.utc) + timedelta(hours=5.5) + timedelta(days=1)).strftime('%Y-%m-%d')  # IST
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
    def no_sideways(where):
        w = p.evaluate('() => [document.documentElement.scrollWidth, window.innerWidth]')
        if w[0] > w[1] + 1: raise Exception(f'{where}: page is {w[0]} px wide in a {w[1]} px window')
    def pick_station(name, text, code):
        p.fill(f'input[name={name}]', text)
        p.get_by_role('option', name=re.compile(code)).first.click()
    def lvl(): return p.locator('.level h1').first.inner_text()

    # ---- the judges' path: demo trip, alerts, recovery, offline, family (11 steps)
    def above(a, b, where):
        ya, yb = a.bounding_box()['y'], b.bounding_box()['y']
        if not ya < yb: raise Exception(f'{where}: expected {ya:.0f} px above {yb:.0f} px')
    def home():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for()
        # the owner's order: "Add your ticket" with the PNR field at the top, the search below it (always open, no Close)
        p.get_by_role('heading', name='Add your ticket').wait_for()
        above(p.locator('input[name=pnr]'), p.locator('input[name=from]'), 'home order')
        if p.locator('.search-x').count() or p.locator('.demo-chip').count(): raise Exception('search Close or header Try demo still on Home')
        p.get_by_role('button', name='Scan image').or_(p.get_by_text('Scan image')).first.wait_for(); p.get_by_role('button', name='Paste SMS').wait_for()
        p.get_by_role('button', name='Train number', exact=True).wait_for(); p.locator('.demo-link').wait_for()
        no_sideways('home'); shot('01-home')
    step('home loads: Add your ticket (PNR, Scan image, Paste SMS, Train number) at the top, the search open below it', home)
    step('bad PNR shows a clear error', lambda: (p.fill('input[name=pnr]', 'hello'), p.get_by_role('button', name='Find my ticket').click(), p.locator('.add .error').wait_for()))
    step('demo trip starts green', lambda: (p.locator('.demo-link').click(), p.locator('.level h1').wait_for(), p.wait_for_timeout(800), shot('02-status-green')))
    step('level worsens during the fog night', lambda: (p.wait_for_function("() => /At risk|Missed/.test(document.querySelector('.level h1')?.textContent ?? '')", timeout=120000), no_sideways('live'), shot('03-status-worse')))
    def alerts_card():
        # the history is on the Alerts page now: the Overview has a count, the latest one and a "See alerts" button
        p.wait_for_function("() => /Alerts \\(\\d+\\)/.test(document.body.innerText)", timeout=60000)
        p.locator('.alerts-card').get_by_role('button', name='See alerts').wait_for()
        if p.locator('.alerts-card .alerts').is_visible(): raise Exception('alerts history still listed on the Overview')
    step('alerts: a count and See alerts on the Overview, no history list', alerts_card)
    def trip_layout():
        # under the map: a card per train in order, ONE coloured change line between them (no old chips); map markers
        p.wait_for_function("() => /Missed/.test(document.querySelector('.level h1')?.textContent ?? '')", timeout=120000)
        trains = p.evaluate("() => [...document.querySelectorAll('.trains > .tcard')].map((e) => e.dataset.train)")
        if trains != ['DEMO1', 'DEMO2']: raise Exception(f'train cards not in order: {trains}')
        order = p.evaluate("() => [...document.querySelector('.trains').children].map((e) => e.className.split(' ')[0])")
        if order[:3] != ['tcard', 'change-line', 'tcard']: raise Exception(f'change line not between the trains: {order}')
        if p.locator('.change-line').count() != 1: raise Exception(f"{p.locator('.change-line').count()} change lines for 1 change")
        if p.locator('.chip').count(): raise Exception('old duplicate chip still shown')
        p.locator('.change-line[data-level=red]').get_by_text('Missed').wait_for()
        p.locator('.tcard').first.get_by_text(re.compile(r'Late by \d')).wait_for()
        p.locator('.tcard').first.get_by_text(re.compile('^Last station: ')).wait_for()
        p.locator('.tcard .rel').first.get_by_text(re.compile(r'On time \d+%')).wait_for()
        # the demo's card says Sample data once (no second Sample pill in the reliability block)
        p.locator('.tcard').first.locator('.src-tag', has_text='Sample data').wait_for()
        if p.locator('.tcard').first.locator('.rel .pill', has_text='Sample').count(): raise Exception('sample said twice on the demo card')
        # Missed: the refund button on the top card and on train 1's card
        if p.locator('.level .refund-btn').count() != 1 or p.locator('.tcard .refund-btn').count() != 1: raise Exception('refund (TDR) button missing on the top card or the train card')
        # the map always draws (plain background with no tiles): markers and dots are hard checks
        p.locator('.mk-change').first.wait_for(timeout=15000); p.locator('.mk-start').first.wait_for()
        if int(p.locator('.map-box').get_attribute('data-stations') or 0) < 5: raise Exception('station dots not drawn')
        if 'Lucknow' not in (p.locator('.mk-change .mk-tag').first.inner_text()): raise Exception('change marker has no label')
        no_sideways('trip cards'); shot('03b-trip-cards-missed')
        p.locator('.tcard .refund-btn').click()
        p.wait_for_url(re.compile(r'/recovery\?i=0&tab=refund')); p.locator('.countdown').wait_for()
        p.go_back(); p.locator('.level h1').wait_for()
    step('trip screen: train cards in order, one change line, map markers, refund (TDR) on Missed', trip_layout)
    def planb_hot():
        # Missed: Plan B moved under the status, filled in the level's colour, with its line
        p.locator('.planb-hot').get_by_text('Your plan B is ready').wait_for()
        # and ONE copy of the Travel options card in the actions, right under Share with family / Add to calendar
        if p.locator('.actions .travel-opts .planb-btn').count() != 1: raise Exception('travel options copy missing in the actions')
        if not p.evaluate("() => document.querySelector('.actions .travel-opts').previousElementSibling.classList.contains('tiles')"): raise Exception('travel options copy is not right under the share / calendar tiles')
        if not p.evaluate("() => document.querySelector('.planb-hot').previousElementSibling.classList.contains('level')"): raise Exception('Plan B is not directly under the status')
        shot('03c-planb-hot')
    step('Missed: Plan B under the status, highlighted', planb_hot)
    def recovery_tab():
        # Plan B opens the third tab, Travel options, inside the trip screen
        p.locator('.planb-hot').get_by_role('button', name=re.compile('Plan B: next trains, stay, refund')).click()
        if p.get_by_role('tab', name='Travel options').get_attribute('aria-selected') != 'true': raise Exception('Travel options tab not selected')
        p.locator('.recovery.embedded .fare').first.wait_for(); p.get_by_text('sample', exact=True).first.wait_for(); shot('04-recovery-trains')
    step('recovery: the Travel options tab, trains with fares', recovery_tab)
    step('recovery: stay tab', lambda: (p.get_by_role('button', name=re.compile('Stay the night')).click(), p.get_by_text('Station retiring room').wait_for(), shot('05-recovery-stay')))
    SEEN = {}
    def stay_sections():
        # station buttons that always work (no key), each opening a new tab
        SEEN['recovery'] = re.sub(r'[?#].*$', '', p.url) + '/recovery'  # the page of its own still works
        for name, host in [('Hotels on Google Maps', 'https://www.google.com/maps/search/'), ('Booking.com', 'https://www.booking.com/'), ('MakeMyTrip', 'https://www.makemytrip.com/')]:
            a = p.locator('.stay-links a', has_text=name).first
            a.wait_for()
            href, rel, target = a.get_attribute('href') or '', a.get_attribute('rel') or '', a.get_attribute('target')
            if not href.startswith(host): raise Exception(f'{name} links to {href[:60]}')
            if 'noopener' not in rel or target != '_blank': raise Exception(f'{name} does not open safely in a new tab')
        if 'hotels+near' not in (p.locator('.stay-links a', has_text='Hotels on Google Maps').get_attribute('href') or ''): raise Exception('Google Maps button does not search hotels near the station')
        if p.locator('.stay-links').bounding_box()['y'] < p.locator('.btn-card', has_text='Station retiring room').bounding_box()['y']: raise Exception('retiring room is not first')
        p.get_by_role('heading', name='Hotels near the station').wait_for()
        # honest states: hotel cards with their source named, or a plain "looking" / "none found" line
        if p.locator('.hotel').count():
            p.get_by_text(re.compile('Hotel data from (Google Maps|OpenStreetMap)')).wait_for()
            if p.locator('.hotel .btn', has_text='Book').count() != p.locator('.hotel').count(): raise Exception('a hotel card has no Book link')
        else:
            p.get_by_text(re.compile('Looking for hotels|No hotels found|taking longer')).first.wait_for()
        # rooms online (newer servers): no keys in local mode, so no result cards, only an honest line
        if p.locator('.rooms').count():
            if 'localhost' in BASE and p.locator('.webr').count(): raise Exception('web room results with no search key')
            if not p.locator('.webr').count(): p.locator('.rooms').get_by_text(re.compile('Finding rooms online|not available right now|No room listings')).first.wait_for()
        else: print('  (this server sends no rooms-online part: section hidden)')
        no_sideways('stay tab'); shot('05b-stay-sections')
    step('stay tab: station buttons, rooms online and hotels in honest states', stay_sections)
    step('recovery: refund countdown', lambda: (p.get_by_role('button', name=re.compile('money back')).click(), p.locator('.countdown').wait_for(), shot('06-recovery-refund')))
    step('Hindi switch', lambda: (p.get_by_role('button', name='हिंदी').click(), p.get_by_text('पैसे वापस पाएँ').first.wait_for(), p.get_by_role('button', name='English').click()))
    def offline():
        p.get_by_role('tab', name='Overview').click(); p.locator('.level h1').wait_for(); p.wait_for_timeout(1500)
        ctx.set_offline(True); p.wait_for_timeout(7000)
        p.get_by_text(re.compile('No network')).wait_for(timeout=20000)
        p.locator('.off-line').get_by_text('You are offline. Tracking is approximate now; you will get exact results when you are back online.').wait_for()
        p.get_by_role('tab', name='Map').click()
        if p.get_by_role('button', name='Offline times').count(): raise Exception('Offline times button still on the map')
        p.get_by_role('tab', name='Overview').click(); shot('07-offline'); ctx.set_offline(False)
    step('offline keeps estimating', offline)
    def trip_tabs():
        # Overview order (owner, 19 Dec): map first under the tabs, then status, train cards, weather, then the actions
        above(p.locator('.trip-map'), p.locator('.level').first, 'map above status')
        above(p.locator('.level').first, p.locator('.trains').first, 'status above trains')
        p.locator('.route-wx').wait_for(timeout=15000)
        above(p.locator('.trains').first, p.locator('.route-wx'), 'trains above weather')
        above(p.locator('.route-wx'), p.locator('.actions'), 'weather above the rest')
        if not re.search(r'(unlikely to affect your timing|could slow)', p.locator('.route-wx .wx-line').inner_text()): raise Exception('weather line has no prediction')
        p.locator('.route-wx .src-tag', has_text='Sample').wait_for()
        if p.locator('.route-wx .wx-place').count() < 2: raise Exception('no places in the weather card')
        # Map: passed stations greyed, the last one highlighted, the ones ahead normal
        p.get_by_role('tab', name='Map').click()
        states = p.evaluate("() => [...document.querySelectorAll('.tl-row')].map((e) => e.dataset.state)")
        if 'passed' not in states or 'ahead' not in states or states.count('last') != 1: raise Exception(f'timeline states: {states}')
        if states.index('last') < max(i for i, x in enumerate(states) if x == 'passed'): raise Exception('a passed stop after the last station')
        op = p.evaluate("() => getComputedStyle(document.querySelector('.tl-row.passed:not(.last)')).opacity")
        if float(op) >= 1: raise Exception('passed stops are not faded')
        shot('07b-map-tab')
        # Tickets & more: the tickets, then the journey tools (no "All travel options": it is its own tab)
        p.get_by_role('tab', name='Tickets & more').click()
        p.locator('.ticket-card').first.wait_for(); p.locator('.trip-more .tool-row').first.wait_for()
        above(p.locator('.ticket-card').last, p.locator('.trip-more'), 'tickets above tools')
        if p.get_by_text('All travel options').count(): raise Exception('All travel options row still in the tools')
        shot('07c-tickets-more')
        p.get_by_role('tab', name='Overview').click()
    step('trip tabs: Overview order with weather, map timeline progress, Tickets & more', trip_tabs)
    def family():
        tok = re.search(r'/t/([A-Za-z0-9]+)', p.url).group(1)
        fam = p.evaluate("tok => fetch('/api/trips/' + tok).then(r => r.json()).then(j => j.family)", tok)  # the read-only token
        if not fam or fam == tok: raise Exception('no separate family token')
        p.goto(f'{BASE}/f/{fam}'); p.get_by_text(re.compile('view only')).wait_for()
        if p.get_by_role('button', name=re.compile('Plan B|Trip options|Start tracking')).count(): raise Exception('actions shown')
        if tok in p.content(): raise Exception('family page shows the trip token')
        shot('08-family')
    step('family view is read-only', family)

    # ---- new trip flow: search, track a searched route, add a train by number, my trips
    def search():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for(); p.locator('input[name=from]').wait_for()
        pick_station('from', 'NDLS', 'NDLS')
        # typing over a picked station keeps every key (the first one used to be lost)
        p.click('input[name=from]'); p.locator('input[name=from]').press_sequentially('LKO', delay=40)
        if p.input_value('input[name=from]') != 'LKO': raise Exception('station field lost a key: ' + p.input_value('input[name=from]'))
        p.get_by_role('option', name=re.compile('LKO')).first.click()
        pick_station('to', 'darbhanga', 'DBG')
        p.fill('input[name=date]', TOMORROW)
        p.get_by_role('button', name='More passengers').click()
        p.get_by_role('radio', name=re.compile('3A')).click()
        p.get_by_role('button', name='Search trains', exact=True).click()
        p.locator('.results').wait_for(timeout=30000)
        # local mode (no RailKit): "Live train search is unavailable" first, the 2016 trains folded away until asked for
        p.get_by_text('Live train search is unavailable right now').wait_for()
        if p.locator('.results .opt').count(): raise Exception('2016 results shown before the user asked for them')
        p.get_by_role('button', name=re.compile('from the 2016 timetable')).click()
        if not p.locator('.results .opt').count(): raise Exception('no results')
        p.locator('.results h3', has_text='With one change').wait_for()
        # 3+ direct trains: the server skips one-change routes (saves lookups) and the app offers them on demand (changes=1)
        if not p.locator('.results .route').count():
            p.get_by_role('button', name='Show routes with one change').click()
            p.locator('.results .route').first.wait_for(timeout=30000)
            p.get_by_text(re.compile('Changes looked for at')).first.wait_for()
        no_sideways('search results'); shot('09-search-results')
    step('search LKO to DBG shows trains with the honest 2016 note', search)
    def track_route():
        card = p.locator('.route').first if p.locator('.route').count() else p.locator('.opt').first
        card.get_by_role('button', name='Track this trip').click()
        card.get_by_role('button', name='Track with 2016 times').click()  # 2016 times need a confirm
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+$'), timeout=30000)
        # the first trip of the user's own (WhatsApp off): the "Coming soon" card, once, closed with OK
        d = p.get_by_role('dialog', name=re.compile('WhatsApp updates')); d.wait_for(timeout=15000)
        d.get_by_text('WhatsApp updates are coming soon.', exact=False).wait_for(); shot('10a-coming-soon-once')
        if d.get_by_role('link', name=re.compile('Say hi')).count() or d.get_by_role('button', name='Save contact').count(): raise Exception('WhatsApp buttons in the card')
        d.get_by_role('button', name='OK').click(); d.wait_for(state='detached')
        p.locator('.departs').filter(has_text=re.compile(r'^(In \d+ (weeks?|days?|h)|Departs (in \d+ min|now))')).wait_for()
        p.get_by_text(re.compile(r'Old timetable \(2016\)')).first.wait_for()
        p.locator('.level h1').first.wait_for()
        if p.get_by_role('button', name='Start tracking').count():
            p.get_by_role('button', name='Start tracking').click()
        p.locator('.status .tracking.on').wait_for()
        no_sideways('tracked trip'); shot('10-tracked-trip')
    step('Track this trip creates a trip with a countdown', track_route)
    def clear_search():
        p.goto(BASE); pick_station('from', 'NDLS', 'NDLS'); pick_station('to', 'LKO', 'LKO')
        p.get_by_role('button', name='Search trains', exact=True).click()
        p.locator('.results').wait_for(timeout=30000)
        p.get_by_role('button', name='Clear search').click()
        p.locator('.results').wait_for(state='detached', timeout=5000)
        # the station fields empty on the render after the results close
        p.wait_for_function("() => !document.querySelector('input[name=from]').value && !document.querySelector('input[name=to]').value", timeout=5000)
        p.reload(); p.locator('input[name=pnr]').wait_for()
        if p.locator('.results').count(): raise Exception('cleared results came back after a reload')
    step('Clear search closes the results and empties the form', clear_search)
    def report_bug():
        p.goto(BASE + '/account'); p.locator('#acct-menu').wait_for()
        # the row is the last section of Account (owner: at the bottom)
        last = p.evaluate("[...document.querySelectorAll('#acct-menu .acct-sec')].pop()?.textContent ?? ''")
        if 'Report a bug' not in last: raise Exception('Report a bug is not the last section of Account')
        p.locator('#acct-menu .acct-sec').last.get_by_role('button', name='Report').click()
        p.get_by_role('heading', name='Report a bug').wait_for()
        p.get_by_role('button', name='Send report').click(); p.get_by_text('Tell us what happened').first.wait_for()
        p.fill('textarea[name=what]', 'e2e: the map did not move'); p.fill('input[name=contact]', 'tester@example.com')
        p.get_by_text('Technical details sent with the report').click(); p.get_by_text('version:').wait_for()
        p.get_by_role('button', name='Send report').click(); p.get_by_text(re.compile(r'Your report [0-9a-f]{10} was sent')).wait_for(timeout=15000)
        shot('16-report-bug')
    step('Report a bug at the bottom of Account sends a report', report_bug)
    def add_by_number():
        p.goto(BASE); (p.locator('input[name=trainNo]').count() or p.get_by_role('button', name='Train number', exact=True).click())
        p.fill('input[name=trainNo]', '19165'); p.fill('input[name=trainDate]', TOMORROW)
        pick_station('boardAt', 'lucknow', 'LKO'); pick_station('getOffAt', 'DBG', 'DBG')
        shot('11-add-by-number')
        p.get_by_role('button', name='Add this train').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+'), timeout=30000)
        p.get_by_text('Is this your whole trip?').wait_for()
        if p.get_by_role('dialog').count(): raise Exception('the Coming soon card came back after it was closed')
        p.get_by_text(re.compile('Sabarmati', re.I)).first.wait_for()
        p.get_by_role('button', name='That is my whole trip').click()
    step('add a train by number and date', add_by_number)
    def one_train_options():
        # a real one-train trip: Trip options always there, the Weather watch card (pending, clear or a hazard)
        p.locator('.wx').wait_for(timeout=15000)
        if not p.locator('.wx').get_by_text(re.compile('from 24 h before the train|Checking the weather|No weather risk on your route · checked|Watch|Warning')).count(): raise Exception('weather card says nothing')
        shot('11b-one-train-trip')
        p.locator('.actions').get_by_role('button', name=re.compile('Trip options')).click()
        p.get_by_role('heading', name=re.compile('Options for train 19165')).wait_for(timeout=30000)
        if p.get_by_text('All connections are on track.').count(): raise Exception('one-train options say all on track')
        if p.get_by_role('button', name='Go back').count(): raise Exception('Go back tab on a one-train trip')
        shot('11c-one-train-options')
        p.get_by_role('button', name=re.compile('Stay the night')).click(); p.get_by_text('Station retiring room').wait_for()
        p.get_by_role('button', name=re.compile('money back')).click(); p.get_by_text('File your refund before the train leaves').wait_for()
        p.locator('.countdown').wait_for(); shot('11d-one-train-refund')
    step('one-train trip: Trip options and Weather watch; its options make sense', one_train_options)
    def screenshot_ticket():
        img = p.screenshot()  # any picture will do: local mode has the AI reader switched off, so this must fail clearly
        p.goto(BASE); p.locator('input[name=pnr]').wait_for()
        p.set_input_files('.add input[type=file]', files=[{'name': 'ticket.png', 'mimeType': 'image/png', 'buffer': img}])
        p.locator('.add .error').filter(has_text=re.compile('not available right now')).wait_for(timeout=20000)
    step('ticket screenshot is shrunk and sent; a clear error when reading is off', screenshot_ticket)
    def my_trips():
        p.get_by_role('link', name='My trips').click(); p.wait_for_url(re.compile('/trips$'))
        p.locator('.trip').filter(has_text='19165').first.wait_for(timeout=20000)
        if p.locator('.trip').count() < 3: raise Exception(f'expected 3 trips, saw {p.locator(".trip").count()}')
        p.locator('.trip .departs').first.wait_for(); p.wait_for_timeout(500)
        in_order()
        if p.get_by_text(re.compile('Starts in')).count(): raise Exception('old countdown wording "Starts in" still shown')
        no_sideways('my trips'); shot('12-my-trips')
    def in_order():
        # every current trip is one row with its own countdown, earliest departure first (firstDep as saved on the phone)
        rows = p.evaluate("""() => {
            const dep = Object.fromEntries(JSON.parse(localStorage.getItem('nama:trips') || '[]').map((x) => [x.token, x.firstDep]));
            return [...document.querySelectorAll('.mytrips > .trip')].map((el) => ({
                dep: dep[(el.querySelector('.trip-title')?.getAttribute('href') || '').split('/t/')[1]] ?? null,
                cd: el.querySelector('.trip-top .departs')?.textContent || '' }));
        }""")
        if any(not r['cd'] for r in rows): raise Exception(f'a trip row has no countdown: {rows}')
        deps = [r['dep'] for r in rows if r['dep']]
        if deps != sorted(deps): raise Exception(f'trips not in departure order: {rows}')
    step('My trips shows the trips in time order with countdowns', my_trips)
    step('My trips in Hindi', lambda: (p.get_by_role('button', name='हिंदी').click(), p.get_by_role('heading', name='आपकी यात्राएँ').wait_for(), p.locator('.trip .departs').filter(has_text=re.compile(r'(\d+ (हफ़्ते|दिन|घं|मि)) में|अभी रवाना')).first.wait_for(), shot('12b-my-trips-hindi'), p.get_by_role('button', name='English').click()))
    def fix_grouping():
        # Join is offered only for trips that connect: add a train that leaves Darbhanga (where the others end) later on
        p.goto(BASE); (p.locator('input[name=trainNo]').count() or p.get_by_role('button', name='Train number', exact=True).click())
        later = (datetime.now(timezone.utc) + timedelta(hours=5.5) + timedelta(days=2)).strftime('%Y-%m-%d')
        p.fill('input[name=trainNo]', '14006'); p.fill('input[name=trainDate]', later)
        pick_station('boardAt', 'DBG', 'DBG'); pick_station('getOffAt', 'sitamarhi', 'SMI')
        p.get_by_role('button', name='Add this train').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+'), timeout=30000)
        p.get_by_role('button', name='That is my whole trip').click()
        p.get_by_role('link', name='My trips').click(); p.locator('.trip').filter(has_text='14006').wait_for(timeout=20000)
        # tickets for different dates: separate rows, each with its own countdown, the earlier one first
        p.wait_for_timeout(500); in_order()
        a, b2 = p.locator('.mytrips > .trip').filter(has_text='19165').first, p.locator('.mytrips > .trip').filter(has_text='14006').first
        above(a, b2, 'tomorrow\'s ticket above the later one')
        n = p.locator('.trip').count()
        p.get_by_role('button', name='Join with the next trip').first.click()
        p.wait_for_function(f"() => document.querySelectorAll('.trip').length === {n - 1}", timeout=20000)
        # one trip of 2+ trains, none has left yet: each train shows its own countdown
        joined = p.locator('.trip').filter(has_text='14006').first
        legs, cds = joined.locator('.tl-leg').count(), joined.locator('.tl-leg .leg-cd').count()
        if legs < 2 or cds != legs: raise Exception(f'joined trip: {legs} trains, {cds} train countdowns')
        shot('13-joined')
        p.get_by_role('button', name='Split here').last.click()
        p.wait_for_function(f"() => document.querySelectorAll('.trip').length === {n}", timeout=20000)
    step('join two trips, then split them again', fix_grouping)
    def picker_aliases():
        # all-India picker: an old spelling finds the city's stations (Bengaluru from "Bangalore")
        p.goto(BASE); p.locator('input[name=pnr]').wait_for(); p.locator('input[name=from]').wait_for()
        p.fill('input[name=from]', 'Bangalore')
        opt = p.get_by_role('option', name=re.compile(r'Bengaluru|Bangalore|\b(SBC|YPR|SMVB|BNC)\b', re.I)).first
        opt.wait_for(timeout=10000)
        shot('09b-picker-bangalore')
        p.fill('input[name=from]', 'Bengaluru')
        try: p.get_by_role('option', name=re.compile(r'\b(SBC|YPR|SMVB|BNC|BNCE)\b')).first.wait_for(timeout=5000)
        except Exception: print('  (note: this server does not know the new spelling "Bengaluru" yet; the all-India station list is not merged)')
        p.fill('input[name=from]', '')
    step('station picker: "Bangalore" lists Bengaluru stations', picker_aliases)

    # ---- account (web-account unit): privacy, station banner, sign-in
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import account_steps; account_steps.run(p, ctx, BASE, step, lambda n: shot('a' + n))
    # ---- cross-unit wiring (integration): pop-up after the user's own trip, account trips in My trips, honest real-trip options
    import integration_steps; integration_steps.run(b, BASE, step, OUT, errs, TOMORROW)
    # ---- offline tracking (g1-offline): GPS replay with the network cut moves the marker; back online, no alert twice
    import offline_steps; offline_steps.run(b, BASE, step, OUT, errs)
    # ---- a PNR that cannot be checked: the ticket text builds the trip, or the Train no. tab (pnr-fallback)
    import pnr_steps; pnr_steps.run(b, BASE, step, OUT, errs, TOMORROW)
    # ---- duplicates and Delete trip (tester report): one trip for the same train, deleted for good
    import delete_steps; delete_steps.run(b, BASE, step, OUT, errs, TOMORROW)

    # ---- laptop layout
    lap = b.new_context(viewport={'width': 1280, 'height': 800}, geolocation={'latitude': 27.3, 'longitude': 79.1}, permissions=['geolocation'])
    q = lap.new_page(); q.on('pageerror', lambda e: errs.append(str(e)))
    def laptop():
        q.goto(BASE); q.locator('input[name=pnr]').wait_for(); q.screenshot(path=f'{OUT}/20-laptop-home.png')
        q.locator('input[name=pnr]').wait_for(); q.locator('input[name=from]').wait_for()
        q.fill('input[name=from]', 'NDLS'); q.get_by_role('option', name=re.compile('NDLS')).first.click()
        q.fill('input[name=to]', 'LKO'); q.get_by_role('option', name=re.compile('LKO')).first.click()
        q.fill('input[name=date]', TOMORROW); q.get_by_role('button', name='Search trains', exact=True).click()
        q.get_by_role('button', name=re.compile('from the 2016 timetable')).click(timeout=30000)
        q.locator('.results .opt').first.wait_for(timeout=30000); q.wait_for_timeout(600)
        q.screenshot(path=f'{OUT}/21-laptop-search.png', full_page=True)
        q.locator('.opt').first.get_by_role('button', name='Track this trip').click()
        q.locator('.opt').first.get_by_role('button', name='Track with 2016 times').click(); q.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+$'), timeout=30000)
        soon = q.get_by_role('dialog', name=re.compile('WhatsApp updates')); soon.wait_for(timeout=15000)  # first own trip on this laptop
        q.screenshot(path=f'{OUT}/22a-laptop-coming-soon.png'); soon.get_by_role('button', name='OK').click(); soon.wait_for(state='detached')
        q.locator('.departs').first.wait_for()
        try: q.locator('.mk-stop').first.wait_for(timeout=15000)  # map tiles come from the internet; the page works without them
        except Exception: print('  (map markers not drawn yet)')
        q.locator('.wx').wait_for(timeout=15000); q.get_by_role('button', name=re.compile('Trip options')).wait_for()
        q.wait_for_timeout(1500); q.screenshot(path=f'{OUT}/22-laptop-trip.png')
        q.get_by_role('link', name='My trips').click(); q.locator('.trip').first.wait_for(); q.wait_for_timeout(800)
        q.screenshot(path=f'{OUT}/23-laptop-mytrips.png', full_page=True)
        if SEEN.get('recovery'):  # the demo trip's options: stay tab in two columns
            q.goto(SEEN['recovery']); q.get_by_role('button', name=re.compile('Stay the night')).click()
            q.locator('.stay-links').wait_for(); q.wait_for_timeout(1500); q.screenshot(path=f'{OUT}/24-laptop-stay.png', full_page=True)
        w = q.evaluate('() => [document.documentElement.scrollWidth, window.innerWidth]')
        if w[0] > w[1] + 1: raise Exception(f'laptop page is {w[0]} px wide')
    step('laptop layout: search, trip, my trips', laptop)
    b.close()
real = [e for e in errs if not re.search(r'maplibre|tiles|Failed to fetch|NetworkError|AJAXError|openfreemap', e, re.I)]
print(f'\n{len(real)} failure(s): {real}' if real else '\nE2E passed'); sys.exit(1 if real else 0)
